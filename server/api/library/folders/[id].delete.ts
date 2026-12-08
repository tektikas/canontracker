// Deleting a folder never deletes documents: they (and any subfolders) move up to where the folder was.
// ?if_empty=1 (c202, the ops layout script): delete only an empty folder (no document row of any version, no subfolder), checked
// inside the delete's transaction; anything in it answers 409 FOLDER_NOT_EMPTY and changes nothing. Without it, as before.
export default defineEventHandler((event) => {
  const folder = getFolder(getRouterParam(event, 'id')!)
  const ifEmpty = getQuery(event).if_empty === '1'
  const db = useDb()
  const path = folderPath(folder.id)
  const countDocs = () => (db.prepare('select count(distinct filename) n from documents where project_id = ? and folder_id = ?').get(pid(), folder.id) as { n: number }).n
  const listSubfolders = () => db.prepare('select id, name from folders where project_id = ? and parent_id = ?').all(pid(), folder.id) as { id: string, name: string }[]
  return tx(() => {
    // Read again under the write lock, so the count audited and answered is the one the delete acted on.
    const moved = countDocs()
    const subfolders = listSubfolders()
    if (ifEmpty && (moved || subfolders.length))
      throw createError({ statusCode: 409, statusMessage: 'FOLDER_NOT_EMPTY', message: 'This folder isn’t empty, so it wasn’t deleted.', data: { code: 'FOLDER_NOT_EMPTY', documents: moved, subfolders: subfolders.length } })
    if (!ifEmpty) checkFileNames(db.prepare('select distinct name, filename from documents where project_id = ? and folder_id = ?').all(pid(), folder.id) as { name: string, filename: string }[], folder.parent_id)
    db.prepare('update documents set folder_id = ? where project_id = ? and folder_id = ?').run(folder.parent_id, pid(), folder.id)
    for (const s of subfolders) checkFolderName(s.name, folder.parent_id, s.id)
    db.prepare('update folders set parent_id = ? where project_id = ? and parent_id = ?').run(folder.parent_id, pid(), folder.id)
    db.prepare('delete from folders where id = ?').run(folder.id)
    audit('folder.deleted', 'folder', folder.id, { name: path, documents: moved, subfolders: subfolders.length, to: folderPath(folder.parent_id) })
    return { ok: true, documents: moved, subfolders: subfolders.length, to: folder.parent_id }
  })
})
