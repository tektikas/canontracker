#!/usr/bin/env bash
# Deploy a Swarm stack, force-update only app services that stack deploy left untouched, wait
# until every app service converges onto the deployed image (tag + digest), then keep watching
# them: a service that turns unhealthy after Swarm called its update completed is rolled back.
# Any rollback, pause, image mismatch, or timeout exits non-zero.
#
# Nothing here belongs to one project. Environment:
#   STACK_NAME, REGISTRY, IMAGE_TAG   service <STACK_NAME>_<name> runs <REGISTRY>/<name>:<IMAGE_TAG>
#   CONVERGE_SERVICES                 app services, e.g. "api admin web@compose.landing.yaml";
#                                     name@file adds that compose file, and is skipped without it
#   CONVERGE_TIMEOUT_SEC              longest wait for Swarm to finish (1800)
#   CONVERGE_WATCH_SEC                watch after that, 0 = off (180)
#   CONVERGE_ROLLBACK_TIMEOUT_SEC     longest wait for the old version to run again (600)
#   CONVERGE_POLL_SEC                 seconds between two looks (5)
#   CONVERGE_DOCKER_TIMEOUT_SEC       longest wait for one answer from docker (60)
set -euo pipefail

usage() {
  echo "usage: $0 <deploy_dir>" >&2
  exit 64
}

deploy_dir="${1:-}"
[ -n "$deploy_dir" ] || usage
[ -f "${deploy_dir}/compose.yaml" ] || {
  echo "::error::converge: missing ${deploy_dir}/compose.yaml" >&2
  exit 64
}

: "${STACK_NAME:?STACK_NAME is required}"
: "${REGISTRY:?REGISTRY is required}"
: "${IMAGE_TAG:?IMAGE_TAG is required}"
: "${CONVERGE_SERVICES:?CONVERGE_SERVICES is required}"

# Worst case with start_period 300 s, 6 hanging healthchecks (150 s) and a 240 s monitor:
# 690 s for the update, the same again for Swarm's own rollback, 30 s stop_grace_period = 1410 s.
# Services update side by side.
timeout_sec="${CONVERGE_TIMEOUT_SEC:-1800}"
watch_sec="${CONVERGE_WATCH_SEC:-180}"
rollback_timeout_sec="${CONVERGE_ROLLBACK_TIMEOUT_SEC:-600}"
poll_sec="${CONVERGE_POLL_SEC:-5}"
max_read_retries=5

[[ "$timeout_sec" =~ ^[1-9][0-9]*$ ]] || {
  echo "::error::converge: CONVERGE_TIMEOUT_SEC must be a positive integer (got: ${timeout_sec})" >&2
  exit 64
}
[[ "$watch_sec" =~ ^[0-9]+$ ]] || {
  echo "::error::converge: CONVERGE_WATCH_SEC must be a whole number (got: ${watch_sec})" >&2
  exit 64
}
[[ "$rollback_timeout_sec" =~ ^[1-9][0-9]*$ ]] || {
  echo "::error::converge: CONVERGE_ROLLBACK_TIMEOUT_SEC must be a positive integer (got: ${rollback_timeout_sec})" >&2
  exit 64
}
[[ "$poll_sec" =~ ^[0-9]+([.][0-9]+)?$ ]] || {
  echo "::error::converge: CONVERGE_POLL_SEC must be a non-negative number (got: ${poll_sec})" >&2
  exit 64
}

wait_err_file="$(mktemp)"
trap 'rm -f "$wait_err_file"' EXIT

join_by() {
  local sep="$1"
  shift
  local out="" item
  for item in "$@"; do
    if [ -n "$out" ]; then
      out+="${sep}${item}"
    else
      out="$item"
    fi
  done
  printf '%s' "$out"
}

sleep_if_positive() {
  local sec="$1"
  if [[ "$sec" != "0" && "$sec" != "0.0" ]]; then
    sleep "$sec"
  fi
}

# A docker call that never answers must not hang the deploy: it counts as a failed read.
docker_limited() {
  timeout "${CONVERGE_DOCKER_TIMEOUT_SEC:-60}" docker "$@"
}

# Lists services matching ${STACK_NAME}_ outside an `if` condition so any docker daemon
# error aborts immediately under `set -e` instead of being mistaken for "missing".
list_stack_services() {
  docker_limited service ls --filter "name=${STACK_NAME}_" --format '{{.Name}}'
}

has_exact_line() {
  local haystack="$1"
  local needle="$2"
  # No pipe: with pipefail, `printf | grep -q` can report an existing line as missing (SIGPIPE).
  [ -n "$haystack" ] && grep -Fxq -- "$needle" <<<"$haystack"
}

inspect_service() {
  local svc="$1"
  docker_limited service inspect \
    --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}|{{.Version.Index}}|{{if .UpdateStatus}}{{.UpdateStatus.State}}{{end}}|{{if .UpdateStatus}}{{if .UpdateStatus.StartedAt}}{{.UpdateStatus.StartedAt}}{{end}}{{end}}|{{if .UpdateStatus}}{{.UpdateStatus.Message}}{{end}}' \
    "$svc"
}

inspect_spec() {
  local svc="$1"
  docker_limited service inspect --format '{{json .Spec.TaskTemplate}}' "$svc"
}

DOCKER_OUT=""
DOCKER_ERR=""

# Used inside the wait loop only so transient docker CLI read errors can be retried.
run_docker_read() {
  local rc=0
  if DOCKER_OUT="$("$@" 2>"$wait_err_file")"; then
    DOCKER_ERR=""
    return 0
  else
    rc=$?
    DOCKER_ERR="$(tr '\n' ' ' <"$wait_err_file" | sed 's/[[:space:]]*$//')"
    return "$rc"
  fi
}

images_match() {
  local running="$1"
  local wanted="$2"
  [ -n "$running" ] && [ -n "$wanted" ] || return 1
  if [[ "$wanted" == *@sha256:* ]]; then
    [ "$running" = "$wanted" ]
  else
    [ "$running" = "$wanted" ] || [[ "$running" == "${wanted}@sha256:"* ]]
  fi
}

TASK_TOTAL_DESIRED=0
TASK_RUNNING_COUNT=0
TASK_ALL_MATCH_WANTED=0
TASK_ANY_WRONG_RUNNING=0
TASK_RUNNING_SUMMARY="<none>"

parse_running_tasks() {
  local ps_out="$1"
  local wanted="$2"
  local state image
  local running_imgs=()
  local non_running_states=()

  TASK_TOTAL_DESIRED=0
  TASK_RUNNING_COUNT=0
  TASK_ALL_MATCH_WANTED=1
  TASK_ANY_WRONG_RUNNING=0

  while IFS='|' read -r state image; do
    [ -z "$state" ] && [ -z "$image" ] && continue
    TASK_TOTAL_DESIRED=$((TASK_TOTAL_DESIRED + 1))
    if [[ "$state" == "Running" || "$state" == "Running "* ]]; then
      TASK_RUNNING_COUNT=$((TASK_RUNNING_COUNT + 1))
      running_imgs+=("$image")
      if ! images_match "$image" "$wanted"; then
        TASK_ALL_MATCH_WANTED=0
        TASK_ANY_WRONG_RUNNING=1
      fi
    else
      non_running_states+=("${state}:${image}")
      TASK_ALL_MATCH_WANTED=0
    fi
  done <<<"$ps_out"

  if [ "$TASK_TOTAL_DESIRED" -eq 0 ] || [ "$TASK_RUNNING_COUNT" -eq 0 ]; then
    TASK_ALL_MATCH_WANTED=0
  fi

  if [ "${#running_imgs[@]}" -gt 0 ]; then
    TASK_RUNNING_SUMMARY="$(join_by "," "${running_imgs[@]}")"
  elif [ "${#non_running_states[@]}" -gt 0 ]; then
    TASK_RUNNING_SUMMARY="<none> ($(join_by "," "${non_running_states[@]}"))"
  else
    TASK_RUNNING_SUMMARY="<none>"
  fi
}

# One look at a service during the watch: the ids of its tasks, and whether all of them run the
# given image. Swarm fails a task as soon as its container is unhealthy and starts another one,
# so a task that is not Running, or that has a new id, means the version did not stay healthy.
LOOK_IDS=""
LOOK_SEEN=""
LOOK_ALL_RUNNING=0

look_at_tasks() {
  local svc="$1" image_wanted="$2" id state image
  run_docker_read docker_limited service ps --no-trunc --filter desired-state=running \
    --format '{{.ID}}|{{.CurrentState}}|{{.Image}}' "$svc" || return 1
  LOOK_IDS=""
  LOOK_SEEN=""
  LOOK_ALL_RUNNING=1
  while IFS='|' read -r id state image; do
    [ -n "$id" ] || continue
    LOOK_IDS+="${id} "
    LOOK_SEEN+="${LOOK_SEEN:+,}${state}:${image}"
    if [[ "$state" != Running* ]] || ! images_match "$image" "$image_wanted"; then
      LOOK_ALL_RUNNING=0
    fi
  done <<<"$DOCKER_OUT"
  if [ -z "$LOOK_IDS" ]; then
    LOOK_ALL_RUNNING=0
    LOOK_SEEN="<none>"
  fi
}

declare -A ok_ids
remember_tasks() {
  local short="$1"
  ok_ids[$short]=""
  [ "$watch_sec" -gt 0 ] || return 0
  # A failed read is no verdict: the first look of the watch sets the ids instead.
  if look_at_tasks "${STACK_NAME}_${short}" "${wanted_image[$short]}"; then
    ok_ids[$short]="$LOOK_IDS"
  else
    return 1
  fi
}

# Identity of a version: image (with digest) plus the runtime fields that define what runs.
# Swarm fills defaults (DNSConfig, RestartPolicy.Delay) only on .Spec and omits them on
# .PreviousSpec, so one template inspects both sides to avoid false mismatches or drift.
version_identity() {
  local svc="$1" side="$2"
  docker_limited service inspect \
    --format "{{with ${side}}}{{with .TaskTemplate.ContainerSpec}}{{json .Image}}|{{json .Env}}|{{json .Command}}|{{json .Args}}|{{json .Secrets}}|{{json .Configs}}|{{json .Mounts}}{{end}}{{end}}" \
    "$svc"
}

# Asks Swarm for the version from before this deploy. A second rollback would bring the broken
# version back, so every try first checks what runs now and what Swarm would go back to.
ROLLBACK_NOTE=""
start_rollback() {
  local short="$1" svc="${STACK_NAME}_$1" try
  if [ "${pre_exists[$short]}" -eq 0 ]; then
    ROLLBACK_NOTE="not rolled back: first deploy, there is no older version"
    return 1
  fi
  if [ "${forced[$short]}" -eq 1 ]; then
    ROLLBACK_NOTE="not rolled back: this version already ran before the deploy"
    return 1
  fi
  for ((try = 1; try <= max_read_retries; try++)); do
    if run_docker_read inspect_spec "$svc"; then
      if [ "$DOCKER_OUT" = "${pre_spec[$short]}" ]; then
        ROLLBACK_NOTE="rollback to ${pre_image[$short]}"
        return 0
      fi
      if run_docker_read version_identity "$svc" .PreviousSpec; then
        if [ -z "$DOCKER_OUT" ] || [ "$DOCKER_OUT" != "${pre_identity[$short]}" ]; then
          ROLLBACK_NOTE="NOT ROLLED BACK: Swarm no longer keeps the version from before this deploy (${pre_image[$short]}); do it by hand"
          return 1
        fi
        if run_docker_read docker_limited service rollback --detach "$svc"; then
          ROLLBACK_NOTE="rollback to ${pre_image[$short]}"
          return 0
        fi
      fi
    fi
    echo "converge: ${svc} rollback try ${try}/${max_read_retries} failed: ${DOCKER_ERR:-unknown error}" >&2
    sleep_if_positive "$poll_sec"
  done
  ROLLBACK_NOTE="NOT ROLLED BACK: docker refused ${max_read_retries} times (${DOCKER_ERR:-unknown error}); do it by hand"
  return 1
}

compose_files=(-c "${deploy_dir}/compose.yaml")
services=()
for entry in $CONVERGE_SERVICES; do
  short="${entry%%@*}"
  [[ "$entry" =~ ^[A-Za-z0-9_.-]+(@[A-Za-z0-9_.-]+)?$ ]] || {
    echo "::error::converge: bad entry in CONVERGE_SERVICES: ${entry}" >&2
    exit 64
  }
  if [[ "$entry" == *@* ]]; then
    file="${entry#*@}"
    if [ ! -f "${deploy_dir}/${file}" ]; then
      echo "converge: skipping ${STACK_NAME}_${short} (no ${file})"
      continue
    fi
    compose_files+=(-c "${deploy_dir}/${file}")
  fi
  services+=("$short")
done
[ "${#services[@]}" -gt 0 ] || {
  echo "::error::converge: CONVERGE_SERVICES names no service to deploy" >&2
  exit 64
}

# 1. Snapshot each app service's TaskTemplate, image, and update status before stack deploy.
declare -A pre_exists pre_spec pre_identity pre_image pre_version pre_state pre_started
pre_listed="$(list_stack_services)"

for short in "${services[@]}"; do
  svc="${STACK_NAME}_${short}"
  if has_exact_line "$pre_listed" "$svc"; then
    pre_exists[$short]=1
    info="$(inspect_service "$svc")"
    pre_spec[$short]="$(inspect_spec "$svc")"
    pre_identity[$short]="$(version_identity "$svc" .Spec)"
    IFS='|' read -r pre_image[$short] pre_version[$short] pre_state[$short] pre_started[$short] _ <<<"$info"
    echo "converge: pre-deploy ${svc} image=${pre_image[$short]} version=${pre_version[$short]} state=${pre_state[$short]:-none} started=${pre_started[$short]:-none}"
  else
    pre_exists[$short]=0
    pre_spec[$short]=""
    pre_identity[$short]=""
    pre_image[$short]=""
    pre_version[$short]=""
    pre_state[$short]=""
    pre_started[$short]=""
    echo "converge: pre-deploy ${svc} does not exist yet (first deploy)"
  fi
done

# 2. Deploy the stack.
docker stack deploy "${compose_files[@]}" "$STACK_NAME" \
  --prune --with-registry-auth --resolve-image always

# 3. Inspect post-deploy state; force-update only services that stack deploy left untouched.
# Swarm's UpdateService resets UpdateStatus to nil on every stack deploy, changed or not.
# Detect "changed" synchronously from Spec.TaskTemplate diff or a non-empty new StartedAt
# (which also catches a rollback that reverted Spec before our first inspect) so no settle
# sleep decides safety and a changed service is never force-updated.
declare -A wanted_image wanted_desc expect_update forced post_image post_version post_state post_started
post_listed="$(list_stack_services)"

for short in "${services[@]}"; do
  svc="${STACK_NAME}_${short}"
  forced[$short]=0
  if ! has_exact_line "$post_listed" "$svc"; then
    echo "::error::converge: ${svc} does not exist after docker stack deploy" >&2
    exit 1
  fi
  info="$(inspect_service "$svc")"
  IFS='|' read -r post_image[$short] post_version[$short] post_state[$short] post_started[$short] _ <<<"$info"

  expected_ref="${REGISTRY}/${short}:${IMAGE_TAG}"
  if [[ "${post_state[$short]}" == rollback_* ]] \
    && [ "${pre_exists[$short]}" -eq 1 ] \
    && [ "${post_image[$short]}" = "${pre_image[$short]}" ] \
    && { [ "${post_image[$short]}" = "$expected_ref" ] || [[ "${post_image[$short]}" == "${expected_ref}@sha256:"* ]]; }; then
    wanted_image[$short]="$expected_ref"
    wanted_desc[$short]="wanted tag ${expected_ref}, new digest unknown"
  elif [ "${post_image[$short]}" = "$expected_ref" ] || [[ "${post_image[$short]}" == "${expected_ref}@sha256:"* ]]; then
    wanted_image[$short]="${post_image[$short]}"
    wanted_desc[$short]="wanted=${wanted_image[$short]}"
  else
    wanted_image[$short]="$expected_ref"
    wanted_desc[$short]="wanted=${wanted_image[$short]}"
  fi

  if [ "${pre_exists[$short]}" -eq 0 ]; then
    expect_update[$short]=0
    echo "converge: ${svc} created by stack deploy (${wanted_desc[$short]}); skipping --force"
  elif [ "${post_image[$short]}" != "${pre_image[$short]}" ]; then
    expect_update[$short]=1
    echo "converge: ${svc} image changed (${pre_image[$short]} -> ${post_image[$short]}); skipping --force"
  elif [ "$(inspect_spec "$svc")" != "${pre_spec[$short]}" ]; then
    expect_update[$short]=1
    echo "converge: ${svc} TaskTemplate changed by stack deploy; skipping --force"
  elif [ -n "${post_started[$short]}" ] && [ "${post_started[$short]}" != "${pre_started[$short]}" ]; then
    expect_update[$short]=1
    echo "converge: ${svc} update already started by stack deploy (state=${post_state[$short]:-none} started=${post_started[$short]}); skipping --force"
  elif [ "${post_state[$short]}" = "updating" ] || [ "${post_state[$short]}" = "rollback_started" ]; then
    expect_update[$short]=1
    echo "converge: ${svc} update already active after stack deploy (state=${post_state[$short]}); skipping --force"
  else
    echo "converge: ${svc} unchanged by stack deploy (same TaskTemplate); running forced update"
    docker service update --detach --force --with-registry-auth "$svc"
    expect_update[$short]=1
    forced[$short]=1
  fi
done

# 4. Wait until every app service finishes its update (or rollback) and check the running image.
declare -A done_status fail_reason read_errors
for short in "${services[@]}"; do
  done_status[$short]="pending"
  fail_reason[$short]=""
  read_errors[$short]=0
done

deadline=$((SECONDS + timeout_sec))

while true; do
  pending_count=0
  for short in "${services[@]}"; do
    [ "${done_status[$short]}" = "pending" ] || continue
    svc="${STACK_NAME}_${short}"

    if ! run_docker_read inspect_service "$svc"; then
      read_errors[$short]=$((read_errors[$short] + 1))
      if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
        echo "::error::converge failed: service=${svc} docker service inspect failed after ${max_read_retries} retries (${DOCKER_ERR:-unknown error})" >&2
        exit 1
      fi
      echo "converge: ${svc} docker service inspect failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
      pending_count=$((pending_count + 1))
      continue
    fi
    IFS='|' read -r cur_image cur_version cur_state cur_started cur_msg <<<"$DOCKER_OUT"

    if [ "${expect_update[$short]}" -eq 1 ]; then
      is_pending_start=0
      if [ -n "${pre_started[$short]}" ] && [ "$cur_started" = "${pre_started[$short]}" ]; then
        is_pending_start=1
      elif [ -z "$cur_started" ] && [ -z "$cur_state" ]; then
        is_pending_start=1
      fi

      if [ "$is_pending_start" -eq 1 ]; then
        read_errors[$short]=0
        pending_count=$((pending_count + 1))
        continue
      fi

      case "$cur_state" in
        updating | rollback_started)
          read_errors[$short]=0
          pending_count=$((pending_count + 1))
          ;;
        completed)
          if ! run_docker_read docker_limited service ps --no-trunc --filter desired-state=running --format '{{.CurrentState}}|{{.Image}}' "$svc"; then
            read_errors[$short]=$((read_errors[$short] + 1))
            if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
              echo "::error::converge failed: service=${svc} docker service ps failed after ${max_read_retries} retries (${DOCKER_ERR:-unknown error})" >&2
              exit 1
            fi
            echo "converge: ${svc} docker service ps failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
            pending_count=$((pending_count + 1))
            continue
          fi
          read_errors[$short]=0
          parse_running_tasks "$DOCKER_OUT" "${wanted_image[$short]}"
          if [ "$TASK_ALL_MATCH_WANTED" -eq 1 ] && images_match "$cur_image" "${wanted_image[$short]}"; then
            if ! remember_tasks "$short"; then
              pending_count=$((pending_count + 1))
              continue
            fi
            done_status[$short]="ok"
            echo "converge: ${svc} ok state=completed running=${TASK_RUNNING_SUMMARY}"
          elif [ "$watch_sec" -gt 0 ] && [ "$TASK_ANY_WRONG_RUNNING" -eq 0 ] && images_match "$cur_image" "${wanted_image[$short]}"; then
            done_status[$short]="ok"
            # Broken between Swarm's «completed» and this look: no id can match, so the watch rolls back.
            ok_ids[$short]="gone-before-watch "
            echo "converge: ${svc} completed but not running any more (${TASK_RUNNING_SUMMARY})" >&2
          else
            done_status[$short]="failed"
            fail_reason[$short]="service=${svc} state=${cur_state} ${wanted_desc[$short]} running=${TASK_RUNNING_SUMMARY}"
          fi
          ;;
        *)
          if ! run_docker_read docker_limited service ps --no-trunc --filter desired-state=running --format '{{.CurrentState}}|{{.Image}}' "$svc"; then
            read_errors[$short]=$((read_errors[$short] + 1))
            if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
              echo "::error::converge failed: service=${svc} docker service ps failed after ${max_read_retries} retries (${DOCKER_ERR:-unknown error})" >&2
              exit 1
            fi
            echo "converge: ${svc} docker service ps failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
            pending_count=$((pending_count + 1))
            continue
          fi
          read_errors[$short]=0
          parse_running_tasks "$DOCKER_OUT" "${wanted_image[$short]}"
          done_status[$short]="failed"
          fail_reason[$short]="service=${svc} state=${cur_state:-unknown} ${wanted_desc[$short]} running=${TASK_RUNNING_SUMMARY}${cur_msg:+ message=${cur_msg}}"
          ;;
      esac
    else
      # First deploy ever: Swarm leaves UpdateStatus empty until the first subsequent update.
      case "$cur_state" in
        updating | rollback_started)
          read_errors[$short]=0
          pending_count=$((pending_count + 1))
          ;;
        "" | completed)
          if ! run_docker_read docker_limited service ps --no-trunc --filter desired-state=running --format '{{.CurrentState}}|{{.Image}}' "$svc"; then
            read_errors[$short]=$((read_errors[$short] + 1))
            if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
              echo "::error::converge failed: service=${svc} docker service ps failed after ${max_read_retries} retries (${DOCKER_ERR:-unknown error})" >&2
              exit 1
            fi
            echo "converge: ${svc} docker service ps failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
            pending_count=$((pending_count + 1))
            continue
          fi
          read_errors[$short]=0
          parse_running_tasks "$DOCKER_OUT" "${wanted_image[$short]}"
          if [ "$TASK_ALL_MATCH_WANTED" -eq 1 ] && images_match "$cur_image" "${wanted_image[$short]}"; then
            if ! remember_tasks "$short"; then
              pending_count=$((pending_count + 1))
              continue
            fi
            done_status[$short]="ok"
            echo "converge: ${svc} ok state=${cur_state:-created} running=${TASK_RUNNING_SUMMARY}"
          elif [ "$TASK_ANY_WRONG_RUNNING" -eq 1 ]; then
            done_status[$short]="failed"
            fail_reason[$short]="service=${svc} state=${cur_state:-created} ${wanted_desc[$short]} running=${TASK_RUNNING_SUMMARY}"
          else
            pending_count=$((pending_count + 1))
          fi
          ;;
        *)
          if ! run_docker_read docker_limited service ps --no-trunc --filter desired-state=running --format '{{.CurrentState}}|{{.Image}}' "$svc"; then
            read_errors[$short]=$((read_errors[$short] + 1))
            if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
              echo "::error::converge failed: service=${svc} docker service ps failed after ${max_read_retries} retries (${DOCKER_ERR:-unknown error})" >&2
              exit 1
            fi
            echo "converge: ${svc} docker service ps failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
            pending_count=$((pending_count + 1))
            continue
          fi
          read_errors[$short]=0
          parse_running_tasks "$DOCKER_OUT" "${wanted_image[$short]}"
          done_status[$short]="failed"
          fail_reason[$short]="service=${svc} state=${cur_state} ${wanted_desc[$short]} running=${TASK_RUNNING_SUMMARY}${cur_msg:+ message=${cur_msg}}"
          ;;
      esac
    fi
  done

  if [ "$pending_count" -eq 0 ]; then
    break
  fi

  if [ "$SECONDS" -ge "$deadline" ]; then
    for short in "${services[@]}"; do
      [ "${done_status[$short]}" = "pending" ] || continue
      svc="${STACK_NAME}_${short}"
      cur_state="unknown"
      cur_msg=""
      if run_docker_read inspect_service "$svc"; then
        IFS='|' read -r _ _ cur_state _ cur_msg <<<"$DOCKER_OUT"
      fi
      TASK_RUNNING_SUMMARY="<unavailable>"
      if run_docker_read docker_limited service ps --no-trunc --filter desired-state=running --format '{{.CurrentState}}|{{.Image}}' "$svc"; then
        parse_running_tasks "$DOCKER_OUT" "${wanted_image[$short]}"
      fi
      done_status[$short]="failed"
      fail_reason[$short]="service=${svc} state=timeout(${cur_state:-none}) ${wanted_desc[$short]} running=${TASK_RUNNING_SUMMARY} after=${timeout_sec}s${cur_msg:+ message=${cur_msg}}"
    done
    break
  fi

  sleep_if_positive "$poll_sec"
done

# 5. Swarm stops watching at the end of its update monitor. A version that begins to hang shortly
# before that is reported «completed» and turns unhealthy afterwards, so watch on.
declare -A rolling_back bad_ids
watched=()
for short in "${services[@]}"; do
  rolling_back[$short]=0
  read_errors[$short]=0
  [ "${done_status[$short]}" != "ok" ] || watched+=("$short")
done

if [ "$watch_sec" -gt 0 ] && [ "${#watched[@]}" -gt 0 ]; then
  echo "converge: watching ${watched[*]} for ${watch_sec}s"
  watch_start=$SECONDS
  while true; do
    last_look=0
    [ $((SECONDS - watch_start)) -lt "$watch_sec" ] || last_look=1
    left=0
    for short in "${watched[@]}"; do
      [ "${done_status[$short]}" = "ok" ] || continue
      svc="${STACK_NAME}_${short}"
      if ! look_at_tasks "$svc" "${wanted_image[$short]}"; then
        read_errors[$short]=$((read_errors[$short] + 1))
        echo "converge: ${svc} docker service ps failed (retry ${read_errors[$short]}/${max_read_retries}): ${DOCKER_ERR:-unknown error}" >&2
        if [ "${read_errors[$short]}" -gt "$max_read_retries" ]; then
          done_status[$short]="failed"
          fail_reason[$short]="service=${svc} could not be watched after completed (${DOCKER_ERR:-unknown error}); not rolled back"
        else
          left=$((left + 1))
          last_look=0
        fi
        continue
      fi
      read_errors[$short]=0
      [ -n "${ok_ids[$short]}" ] || ok_ids[$short]="$LOOK_IDS"
      if [ "$LOOK_ALL_RUNNING" -eq 1 ] && [ "$LOOK_IDS" = "${ok_ids[$short]}" ]; then
        left=$((left + 1))
        continue
      fi
      done_status[$short]="failed"
      bad_ids[$short]="${ok_ids[$short]}${LOOK_IDS}"
      fail_reason[$short]="service=${svc} did not stay healthy: $((SECONDS - watch_start))s into the watch after completed, ${wanted_desc[$short]} seen=${LOOK_SEEN}"
      echo "converge: ${svc} did not stay healthy (${LOOK_SEEN}); rolling back" >&2
      if start_rollback "$short"; then
        rolling_back[$short]=1
      fi
      fail_reason[$short]+=" ${ROLLBACK_NOTE}"
    done
    [ "$left" -gt 0 ] && [ "$last_look" -eq 0 ] || break
    sleep_if_positive "$poll_sec"
  done

  # Wait for the old versions, all side by side.
  rollback_deadline=$((SECONDS + rollback_timeout_sec))
  while true; do
    left=0
    for short in "${watched[@]}"; do
      [ "${rolling_back[$short]}" -eq 1 ] || continue
      svc="${STACK_NAME}_${short}"
      fresh=0
      if look_at_tasks "$svc" "${pre_image[$short]}" && [ "$LOOK_ALL_RUNNING" -eq 1 ]; then
        fresh=1
        for id in $LOOK_IDS; do
          [[ " ${bad_ids[$short]} " != *" ${id} "* ]] || fresh=0
        done
      fi
      if [ "$fresh" -eq 1 ]; then
        rolling_back[$short]=0
        fail_reason[$short]+=" done, the old version is running"
        echo "converge: ${svc} is back on ${pre_image[$short]}"
      elif [ "$SECONDS" -ge "$rollback_deadline" ]; then
        rolling_back[$short]=0
        fail_reason[$short]+=" NOT FINISHED after ${rollback_timeout_sec}s (${LOOK_SEEN:-unknown})"
      else
        left=$((left + 1))
      fi
    done
    [ "$left" -gt 0 ] || break
    sleep_if_positive "$poll_sec"
  done
fi

failed=0
for short in "${services[@]}"; do
  if [ "${done_status[$short]}" != "ok" ]; then
    echo "::error::converge failed: ${fail_reason[$short]}" >&2
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  exit 1
fi

echo "converge: all services converged (${services[*]})"
