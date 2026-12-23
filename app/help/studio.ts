import type { HelpPage } from './types'

export default [
  {
    slug: 'settings',
    group: 'studio',
    title: 'Studio settings',
    summary: 'Name your studio, see your plan and find the tabs for plan, profile, team, projects and agent tokens.',
    where: 'Account menu (your name, bottom of the sidebar) → **Studio settings**',
    shot: { name: 'settings', alt: 'The Studio tab of Studio settings, with the studio name, the plan and the delete section.' },
    see: [
      { label: 'Header', text: 'The studio name and your role in it, for example "you are editor".' },
      { label: 'Tabs', text: '**Studio**, **Plan**, **Profile**, **Team**, **Projects** and **Agents**. Each tab has its own help page.' },
      { label: 'Account menu', text: 'Your name at the bottom of the sidebar opens a menu with **Studio settings**, **Invite teammates** (or **Team**), **Help**, **What’s new** and **Log out**. **What’s new** lists what changed in the latest releases; it also opens once on its own after an update. The light and dark switch beside it remembers your choice.' },
      { label: 'Studio', text: 'The **Studio name** your team sees in the project switcher and on invite links.' },
      { label: 'Plan', text: 'The studio’s current plan. **See plans** opens the [Plan](/help/plan) tab with prices, seats and billing.' },
      { label: 'Delete studio', text: 'How to remove the studio and everything in it. It is done by hand with you, because it can’t be undone.' },
    ],
    tasks: [
      {
        title: 'Rename the studio',
        steps: [
          'Open the account menu and choose **Studio settings**.',
          'Type the new name in **Studio name**.',
          'Click **Save name**; the new name shows in the project switcher right away.',
        ],
      },
      {
        title: 'Ask to delete the studio',
        steps: [
          'On the **Studio** tab, scroll to **Delete studio**.',
          'Click **Contact us to delete**; it opens an email with the studio name filled in.',
          'We remove the studio, its projects, sources and canon together with you; the audit trail is append-only, so this is never automatic.',
        ],
      },
    ],
    roles: [
      { role: 'Owner, admin', can: 'Rename the studio.' },
      { role: 'Editor, viewer', can: 'See the studio name and plan. The name field is read-only.' },
    ],
    related: ['plan', 'profile', 'team', 'projects', 'agents-api', 'roles'],
    keywords: ['studio name', 'rename studio', 'plan', 'pricing', 'delete studio', 'account'],
  },
  {
    slug: 'plan',
    group: 'studio',
    title: 'Plan',
    summary: 'See the studio’s plan, seats and AI usage, choose Individual or Team, raise Team’s AI limit, and manage the card and invoices.',
    where: 'Account menu → **Studio settings** → **Plan**',
    see: [
      { label: 'Your plan', text: 'The current plan with **Current plan**, **Cancelled** or **Payment due**, when it renews or ends, and how many seats are used and invited. A plan CanonTracker provides reads “Team · provided by CanonTracker” (or Individual), with no price and the day it ends, if it has one.' },
      { label: 'Manage billing', text: 'Opens Stripe’s billing page for the studio: change the card, download invoices, switch between Individual and Team, or cancel. On a cancelled plan, a Keep plan button and the plan cards’ Switch buttons open the same page. Owners only.' },
      { label: 'Extra AI', text: 'Team only, on a Team subscription: raise the plan’s monthly AI limit for the whole studio to 2x or 5x, each with its monthly price. It shows the add-on you have, when a change takes effect, and **Cancel extra AI**. Only the add-ons CanonTracker offers right now are listed; if none is, the panel isn’t there. Owners change it; everyone else sees what is on.' },
      { label: 'AI usage', text: 'How much of this month’s AI limit is used and when it resets, as a percentage (with a Team add-on, of the raised limit). **Extra usage** bought earlier, if any, shows as a percentage left (never a dollar amount). On Free it is one line, **This month’s AI use** as a percentage, with the day it renews once you pass 80% and **Upgrade** once it is used up. If AI isn’t included in Free, the tab says so. Owners and admins also see the **History** of AI use, each row as a share.' },
      { label: 'Plans', text: 'Free, Individual and Team with their monthly price, the AI use each includes and how many people. **Choose** a paid plan to go to Stripe Checkout.' },
    ],
    tasks: [
      {
        title: 'Subscribe',
        steps: [
          'On the **Plan** tab, click **Choose** under Individual or Team.',
          'Pay on Stripe’s checkout page; you come back to the Plan tab.',
          'The plan turns on as soon as Stripe confirms the payment, usually within seconds.',
        ],
      },
      {
        title: 'Change the card, see invoices, switch plan or cancel',
        steps: [
          'Click **Manage billing**; Stripe’s billing page opens.',
          'Update the card, download an invoice, switch plan or cancel there, then go back to CanonTracker.',
          'A cancelled plan stays until the end of the month you paid for; then the studio is on Free.',
        ],
      },
      {
        title: 'Raise Team’s AI limit (2x or 5x)',
        steps: [
          'On a Team plan, go to **Extra AI** on the Plan tab and click Add 2x limit or Add 5x limit, then confirm.',
          'The add-on is billed monthly with your Team plan until you cancel. Bought partway through a month, you pay now for the days left and this month’s limit grows by the same share; the full 2x or 5x starts at the next renewal.',
          'Switching from 2x to 5x works the same way, at once: you pay 5x for the days left, less the unused part of your 2x. Switching from 5x to 2x, or **Cancel extra AI**, takes effect when the period you paid for ends: you keep the higher limit until then, nothing is refunded and it doesn’t renew.',
          'After **Cancel extra AI**, adding one again in the same month charges the new add-on for the days left, and this month’s limit adds up everything paid for it: 2x paid for the month, cancelled, then 5x halfway through gives 4x. The Extra AI panel always shows this month’s limit and the one that renews.',
        ],
      },
      {
        title: 'Fix a failed payment',
        steps: [
          'If Stripe can’t take a payment, owners see a red notice with **Update payment**.',
          'Click it, then **Manage billing**, and add a working card. The plan stays on while Stripe tries again.',
        ],
      },
    ],
    sections: [
      {
        title: 'Seats',
        points: [
          'Free and Individual are for one person: to invite anyone, upgrade to Team.',
          'Team has a seat limit. Members and open invite links both count; revoking a link frees its seat.',
          'A studio with more people than its plan allows keeps everyone; it just can’t add anyone until someone leaves.',
        ],
      },
      {
        title: 'How AI use is paid',
        points: [
          'Every AI feature (extraction, the AI critic, Ask, world-rule checks, Research, continuity checks, images, voice) uses the studio’s AI usage: the plan’s monthly limit first, then any extra usage bought earlier.',
          'Individual includes AI usage and Team includes more, shared by the team. Usage limits reset every month.',
          'Team can raise its monthly limit with **Extra AI**: 2x or 5x the plan’s AI, billed monthly with the plan. Usage then reads as a percentage of the raised limit. Free and Individual can’t buy more AI: **Upgrade** to Team instead.',
          'Free includes some AI every month once the owner confirms their e-mail. It renews each month on the day the studio was created (a studio made on the 31st renews on the last day of shorter months), and unused AI doesn’t carry over. One studio per person gets it: a second studio, or a new e-mail address on your profile, doesn’t add more.',
          'On Free you see only a percentage, **This month’s AI use**, on Home, on this tab and in the sidebar. From 80% it also says the day it renews. At 100% AI actions stop until that day, with **Upgrade** for the owner; other members are asked to talk to the owner.',
          'Extra usage can’t be bought any more. Extra usage a studio bought earlier stays, is used only after the plan’s limit and never expires; you see what is left as a percentage (**Extra usage**), which falls as AI uses it. The rate in force when the AI is used applies.',
          'If a payment is being retried, the plan includes no AI usage until Stripe takes it; extra usage bought earlier still works.',
          'While another AI job is running, its expected use is set aside; if that uses up what is left, the next action waits with “AI is busy with another job”.',
          'On a paid plan, when the month’s limit is used up, AI actions stop with a notice until it resets: on Individual with **Upgrade**, on Team with a button to raise the limit where extra AI is offered. Everything that doesn’t use the AI keeps working. A call that is already running finishes, so the last action of the month can go slightly over.',
          'Each month starts fresh: AI used past zero in an earlier month never comes off a later month’s limit.',
          'If an AI action says “AI isn’t available right now. It should be back shortly.”, nothing is wrong with your account or your usage: the AI is paused on CanonTracker’s side. Try again in a while; everything that doesn’t use the AI keeps working.',
          'The sidebar shows how much of this month’s limit is used, and how much extra usage bought earlier is left, both as percentages.',
          'A studio that had the old one-time AI trial keeps what is left of it; it is used after the month’s AI.',
        ],
      },
      {
        title: 'Good to know',
        points: [
          'Billing belongs to the studio, not to a person; every member sees the plan.',
          'Prices are in USD and billed monthly by Stripe. Tax may be added at checkout.',
          'Each month’s included AI use starts again on the day the plan renews.',
          'CanonTracker can provide a studio’s plan, for example during a beta: there is nothing to pay and no Choose button for that plan or below it. Its AI usage starts again on the 1st of each month, and it has no Extra AI (there is no subscription to add it to). When it ends, the studio is back on its Stripe plan or Free, and nobody is removed.',
          'With Extra AI on, switch plans after cancelling it: Stripe’s billing page can’t change a subscription with an add-on on it. Cancelling the whole plan in **Manage billing** ends the add-on with it.',
          'Demo accounts can’t subscribe; sign up first.',
          'The Plan tab works from inside one of the studio’s projects. With no project open, open or create one first.',
        ],
      },
    ],
    roles: [
      { role: 'Owner', can: 'Choose a plan, open **Manage billing**, switch plan and cancel, and on Team add, switch or cancel **Extra AI**.' },
      { role: 'Admin', can: 'See the plan, the seats, the AI usage and its history.' },
      { role: 'Editor, viewer', can: 'See the plan, the renewal date, the seats and the AI usage.' },
    ],
    related: ['settings', 'team', 'roles'],
    keywords: ['billing', 'subscription', 'stripe', 'pricing', 'individual', 'team plan', 'seats', 'invoice', 'card', 'cancel', 'upgrade', 'payment failed', 'extra usage', 'extra AI', '2x limit', '5x limit', 'add-on', 'AI usage', 'trial', 'out of credit', 'usage limit', 'wallet'],
  },
  {
    slug: 'profile',
    group: 'studio',
    title: 'Profile',
    summary: 'Change your name, your log-in email, your colours and your password, and see your role in this studio.',
    where: 'Account menu → **Studio settings** → **Profile**',
    shot: { name: 'profile', alt: 'The Profile tab with name, email, role, the colour palettes and the change password form.' },
    see: [
      { label: 'Your profile', text: 'Your **Name** shows next to your decisions in the audit trail. Your **Email** is how you log in.' },
      { label: 'Your user id', text: 'The id of your account (`usr_…`). Whoever runs your CanonTracker server lists it to make you a site admin; it never changes, even if your email does.' },
      { label: 'Email status', text: '**Confirmed** or **Not confirmed**. Until it is confirmed, a Free studio’s monthly AI stays off; everything else works. **Resend e-mail** sends a new link (three per hour).' },
      { label: 'Role in this studio', text: 'Your role badge and one line on what it lets you do.' },
      { label: 'Colours', text: 'The colours CanonTracker uses for you: Paper (the default, the colours the pictures in this help show), Classic (graphite and burnt orange, the look before Paper), Harbour (cool grey-blue) or High contrast. Each comes in light and dark and follows the light / dark switch. Saved with your account, so every device you sign in on uses it. Shared links, exports, print and e‑mails always use Paper. The palette in use is marked **Selected**; with a palette focused, the arrow keys move the choice.' },
      { label: 'Change password', text: '**Current password**, **New password** (at least 8 characters) and **New password again**.' },
    ],
    tasks: [
      {
        title: 'Change your name or email',
        steps: [
          'Edit **Name** or **Email**.',
          'Click **Save profile**.',
          'Use the new email the next time you log in.',
          'Open the confirmation e-mail we send to the new address and click the Confirm e-mail button.',
        ],
      },
      {
        title: 'Pick your colours',
        steps: [
          'Under **Colours**, click a palette (or focus one and use the arrow keys). The app changes at once, the card says **Selected** and CanonTracker remembers it.',
          'Use the light / dark switch in the sidebar as before: every palette has both.',
        ],
      },
      {
        title: 'Confirm your email',
        steps: [
          'Open the message “Confirm your e-mail for CanonTracker” (check spam if it isn’t there).',
          'Click the Confirm e-mail button; the link works once, for 48 hours, on any device.',
          'No message? Click **Resend** in the banner or **Resend e-mail** on the Profile tab.',
        ],
      },
      {
        title: 'Change your password',
        steps: [
          'Type your **Current password**.',
          'Type the new one in **New password** and again in **New password again**.',
          'Click **Change password**; you stay signed in on this device, every other signed-in browser is signed out, and a short notice is e-mailed to your address.',
        ],
      },
    ],
    sections: [
      {
        title: 'Good to know',
        points: [
          'Changing or resetting your password signs out every other signed-in browser and device (you stay signed in on the one you used). Agent API tokens (`sb_…`) stay active — revoke them on the **Agents** tab if you need to cut off an agent.',
          'Forgot your password? Use “Forgot your password?” on the log-in page to get a one-hour, single-use reset link by e-mail. Resetting your password also confirms your e-mail address.',
          'Your role is set on the **Team** tab by an owner or admin, not here.',
        ],
      },
    ],
    roles: [
      { role: 'Everyone', can: 'Change their own name, email and password.' },
    ],
    related: ['settings', 'team', 'roles'],
    keywords: ['name', 'email', 'password', 'log in', 'account', 'my role'],
  },
  {
    slug: 'team',
    group: 'studio',
    title: 'Team',
    summary: 'See who is in the studio, change roles, and invite people with single-use links.',
    where: 'Sidebar → **Team**, or the account menu → **Invite teammates**',
    shot: { name: 'team', alt: 'The Team tab with the invite form, the members table and the list of roles.' },
    see: [
      { label: 'Invite people', text: 'Pick a **Role** and when the link expires (**Link expires**: 1, 7 or 30 days), then create a link. Owners and admins only.' },
      { label: 'Members', text: 'Everyone in the studio with their role and when they joined. Owners and admins change roles here.' },
      { label: 'Open invite links', text: 'Links that nobody has used yet, with role, creator and expiry. Copy or revoke each one.' },
      { label: 'What each role can do', text: 'One line per role: owner, admin, editor, viewer. Your own role is highlighted.' },
    ],
    tasks: [
      {
        title: 'Invite a teammate',
        steps: [
          'Choose a **Role** and a **Link expires** time.',
          'Click **Create invite link**.',
          'Click **Copy link** and send it yourself, in chat or email; CanonTracker doesn’t send email yet.',
          'Your teammate opens the link, creates an account or logs in, and joins with the role you chose.',
        ],
      },
      {
        title: 'Change someone’s role',
        steps: [
          'Find the person under **Members**.',
          'Pick the new role in their role menu; it saves at once.',
        ],
      },
      {
        title: 'Remove a member or leave the studio',
        steps: [
          'Click **Remove** next to the person, or **Leave** on your own row.',
          'Confirm; they lose access to the studio and its projects, and their past decisions stay in the audit log.',
        ],
      },
      {
        title: 'Revoke an invite link',
        steps: [
          'Under **Open invite links**, click **Revoke** next to the link.',
          'Confirm with **Revoke link**; anyone who has it can no longer join.',
        ],
      },
    ],
    sections: [
      {
        title: 'Invite links',
        points: [
          'Each link works once, for one person, until it expires or you revoke it.',
          'Members and open links count toward the plan’s seats. Free and Individual are for one person, so inviting needs Team; when the seats are all used, **See plans** shows the options. See [Plan](/help/plan).',
          'The invite page shows the studio, who invited you, **Your role** and when the link expires.',
          'Without an account, choose **Create an account to join** or **I already have an account**. Signed in, the button joins with the account you are using.',
          'A used, expired or revoked link says so; ask the person who sent it for a new one.',
        ],
      },
      {
        title: 'Owners',
        points: [
          'Only owners can invite, promote, demote or remove an owner.',
          'A studio always keeps at least one owner. To hand it over, make someone else an owner first.',
        ],
      },
    ],
    roles: [
      { role: 'Owner', can: 'Everything an admin can, plus invite owners and change or remove other owners.' },
      { role: 'Admin', can: 'Create and revoke invite links, change roles and remove members (not owners).' },
      { role: 'Editor, viewer', can: 'See the members and the role list, and leave the studio.' },
    ],
    related: ['roles', 'settings', 'plan', 'profile', 'projects'],
    keywords: ['invite', 'invitation', 'members', 'add people', 'remove member', 'leave studio', 'role', 'owner', 'admin', 'editor', 'viewer'],
  },
  {
    slug: 'projects',
    group: 'studio',
    title: 'Projects',
    summary: 'Every story world in the studio: create a project, open one, and set its medium, language, story calendar, timelines, art style, research profile, conflict defaults and entity types. Owners can also re-run review.',
    description: 'Create and configure CanonTracker projects, including medium, language, story calendar, timelines, entity types, conflict defaults and review reruns.',
    where: 'Sidebar → **Projects**, or the project switcher → **All projects**',
    shot: { name: 'project-settings', alt: 'A project’s settings page in The Ashbell Pass sample, scrolled to Language and Story calendar: the project language and where it came from, the re-phrase and translate-canon actions, and the story calendar choices.' },
    see: [
      { label: 'Project list', text: 'Each project with its medium, number of sources, canon facts, members and last activity. **Open now** marks the one you are in; a badge counts candidates to review.' },
      { label: 'New project', text: 'A name, a **Start with** choice (an empty project or one of the samples) and, for an empty project, its **Medium**. Owners and admins only.' },
      { label: 'Project page', text: 'Click a project name. At the top: counts, and **Open project** (or **Go to home** if it is open now).' },
      { label: 'General', text: '**Project name**, **Medium** (decides the fields on entity pages) and **Art style** (added to every generated image).' },
      { label: 'Language', text: 'The **Project language** the AI writes in for this project: candidates, critic notes, conflict notes, answers, continuity and research. A line under it says where it came from. For the open project, **Re-phrase in** a language and **Translate canon…** bring existing text into it. Names and quotes stay as your sources write them.' },
      { label: 'Story calendar', text: 'How story times read and are typed: numbered story days (`D1`, `D2`), real dates (Day 1 is a date you pick) or your world’s own months and years. A **Preview** shows what D1, D30 and the day before D1 become. After a project’s first source, the AI may suggest a calendar from the dates it found, with the lines it read: **Use this calendar** fills the form for you to check and save, **Ignore** removes the suggestion for good.' },
      { label: 'Research profile', text: 'Field, **Period**, **Place**, **Legal system or procedure** and **Notes for research**, sent with every Research question in the project.' },
      { label: 'Conflict severity by rule', text: 'For each conflict rule, whether new scans mark it **Hard** or **Soft**.' },
      { label: 'Entity types', text: 'The project’s **Entity types**: relabel them, add your own.' },
      { label: 'Timelines', text: 'The **Main timeline** and any branches of the story, each with its branch point, and **Add branch**. The calendar button next to a branch gives it a calendar of its own (a line under it says which); **Project calendar** is the default. See [Timelines](/help/timelines). Without branches every timeline control stays hidden.' },
      { label: 'Re-run review', text: 'Studio owners only: build the project’s review queue again from its sources as they are now. It shows how many sources, words and waiting candidates a run would read and close, and the canon the project has (kept as it is), then **Closed**, **New candidates**, **Already canon** and **Contradict canon** counts once it runs.' },
      { label: 'Danger zone', text: '**Danger zone** replaces the project’s content with a sample.' },
    ],
    tasks: [
      {
        title: 'Create a project',
        steps: [
          'Click **New project**.',
          'Type a **Story or project name**.',
          'In **Start with**, keep **An empty project** or pick a sample: Broken Tide, Lantern Row, The Ashbell Pass, Sherlock Holmes, the Oz books or Alice.',
          'For an empty project, pick its **Medium**: novel or prose, film or series, or game. A sample sets its own.',
          'Click **Create and open**; the new project opens on Home.',
        ],
      },
      {
        title: 'Set the medium and art style',
        steps: [
          'Click the project in the list.',
          'Under **General**, pick a **Medium**: game, novel or prose, or film or series.',
          'Type an **Art style**; it saves when you stop typing.',
        ],
      },
      {
        title: 'Set the project’s language',
        steps: [
          'Click the project in the list and find **Language**. A project shows **Not set yet (English)** until its first source is added; the AI writes in English meanwhile.',
          'Pick another language in **Project language**: English, Turkish, German, French or Spanish. For any other, pick **Other…**, type its name under **Language name** and click **Save**.',
          'The choice saves at once and the line under it says **Chosen in these settings.**',
          'Everything the AI writes from now on is in that language. Text that is already there stays as it was until you re-phrase or translate it.',
        ],
      },
      {
        title: 'Re-phrase candidates and translate canon',
        steps: [
          'Open the project first; a project that isn’t open shows **Open project** here.',
          'Under **Candidates waiting for review**, click **Re-phrase in** the language and confirm. The AI rewrites the wording of waiting candidates that aren’t in it (up to 200 a run). They stay candidates.',
          'Under **Approved canon**, click **Translate canon…**. The AI proposes new wording for each fact; nothing has changed yet.',
          'Untick any proposal you want to keep as it is, then click **Use the new wording for** the number of facts shown. Each confirmed fact becomes a new version of itself with the same quote and evidence; the old wording is kept as a superseded fact.',
        ],
      },
      {
        title: 'Use dates instead of D1, D2',
        steps: [
          'Click the project in the list and find **Story calendar**.',
          'In **Calendar**, pick real dates and set **Day 1 is** to the date the story starts, for example `12 March 2031`.',
          'Or pick your world’s calendar: name the months and their days (**Add month** for more), say which day of which month and **Year** Day 1 is, and add an **Era (optional)**, such as “of the Second Moon”.',
          'Check the **Preview**, then click **Save calendar**. Review, Add fact, Canon, Conflicts, the timeline, exports, answers and agents now show and take dates like `14 March 2031 09:00` or `3 Frostmoon, Year 312, 09:00`.',
        ],
      },
      {
        title: 'Add a branch of the story',
        steps: [
          'Open the project, then its page; a project that isn’t open shows **Open and edit timelines**.',
          'In **Timelines**, click **Add branch**, name it, choose what it **Branches from** and set the **Branch point**.',
          'Click **Add branch** to save. Review, Canon, Conflicts, the Library and Ask now offer **All timelines** to look at one timeline at a time. See [Timelines](/help/timelines).',
        ],
      },
      {
        title: 'Re-run review (owners)',
        steps: [
          'Open the project’s page and find **Re-run review**. Only studio owners see it.',
          'Read the numbers: sources, about how many words, candidates waiting and canon facts.',
          'Click **Re-run review…** and read the dialog: waiting candidates are closed first, canon is not changed, and the AI then reads the latest version of each chapter, scene, recording and World document (Research and Notes are skipped; see [Library](/help/library)). This is an AI run on your plan.',
          'Confirm with **Re-run review**. Reading goes on in the background and you can leave the page; the bar shows how many sources are read.',
          'When it finishes, click **Go to Review**. If it stopped (for example your AI balance ran out) or a restart cut it off, the page says how far it got and offers **Resume**; open candidates are not closed a second time.',
        ],
      },
      {
        title: 'Edit entity types',
        steps: [
          'Open the project, then its page; a project that isn’t open shows **Open and edit types**.',
          'Click **Add type**, or the edit button on a type, and set **Name**, **Plural**, **Colour** and **Icon**.',
          'To remove a type that pages use, pick the type they become in **Move pages to** and confirm.',
        ],
      },
      {
        title: 'Replace a project with a sample',
        steps: [
          'On the project page, find **Danger zone**.',
          'Click **Replace with this** next to the sample you want.',
          'Confirm; sources, canon, conflicts and changes are replaced, the audit trail keeps its history and other projects are not touched.',
        ],
      },
    ],
    sections: [
      {
        title: 'Language, in short',
        points: [
          'A project’s first readable source sets its language, when the words in it make one language clear. A later source never changes it. Loading a sample sets English.',
          'Editors and up can change it, in **Project language**; everyone else sees it. It is saved in the audit log.',
          'Only the words the AI writes are in the language: the candidate’s statement, the critic’s and conflict notes, answers, continuity and research. Names, quotes, times, relation words and story times stay as they are, and the app itself stays in English.',
          'Re-phrase and Translate canon run on the live AI model and use your plan’s AI balance. Re-phrasing never touches canon; translating changes a canon fact only when a person confirms it. Neither is available to agents.',
          'Ask matches a question to canon by its exact words, without word endings, so in a language other than English use the words the facts use.',
        ],
      },
      {
        title: 'Re-run review, in short',
        points: [
          'It is a studio owner’s tool, on the web only (no agent can start it). The person who starts it is named on the run and in the audit log.',
          'It closes every waiting candidate first, as one step: they move to **Rejected** in Review with the reason “Closed by a review re-run started by …”, can be reopened, and canon, rejected and superseded facts are untouched.',
          'It then reads the latest version of every source again, archived ones too. A fact that repeats canon is not made again and counts under **Already canon**. A fact a person rejected stays rejected. One you closed unread is made fresh.',
          'A new candidate that contradicts canon waits in Review and counts under **Contradict canon**. If you accept it, its conflict opens at once.',
          'One run at a time per project. A run that stops can be finished with **Resume**; it reads only what is left.',
          'It needs the live AI model: where a source can’t be read that way, the button stays off and says how many sources can’t be.',
        ],
      },
      {
        title: 'What these settings do and don’t touch',
        points: [
          'Changing the medium keeps every value already filled in on entity pages; it only changes which fields show.',
          'Before any entity page exists, a medium change also swaps the default entity types.',
          'Entity types are notes for your team: canon, conflicts and impact never use them. Renaming a type keeps every page’s type.',
          'Severity defaults apply to new scans. Existing conflicts keep theirs.',
          'The story calendar only changes how story times read. They are stored as day numbers, so every conflict check, the timeline order and impact work the same, and switching back to story days shows `D1`, `D2` again. Days before Day 1 count back (`D0` is the day before). `D3 14:00` is always understood, whatever the calendar.',
          'If someone changes the calendar while you have Add fact or Edit & accept open, saving stops and says so instead of reading your dates in the new calendar. What you typed stays in the form: check the times and save again.',
          'The AI’s calendar suggestion never changes the calendar by itself. It comes once, after the first source of a new project, only when the source states real dates or your world’s months, and only with lines found word for word in it. Projects whose calendar someone already set, and the samples, get none.',
          'Your world’s calendar has no leap years and no weekdays. Real dates have real month lengths and leap years, with no time zones. The samples use story days, and loading one sets the calendar back to story days.',
          'Each project is separate: nothing is shared between projects.',
        ],
      },
    ],
    roles: [
      { role: 'Owner', can: 'Everything an admin can, plus **Re-run review** and **Resume**.' },
      { role: 'Admin', can: 'Create projects, change name, medium, art style, research profile and severity defaults, and replace a project with a sample.' },
      { role: 'Editor', can: 'Set the language, re-phrase candidates, translate canon, set the story calendar, and edit the entity types and timelines of the open project. Everything else on the page is read-only.' },
      { role: 'Viewer', can: 'See the list and each project’s settings, including the language, and open a project.' },
    ],
    related: ['getting-started', 'review', 'timelines', 'entities', 'research', 'conflict-rules', 'roles'],
    keywords: ['new project', 'switch project', 'medium', 'game', 'novel', 'film', 'art style', 'research profile', 'severity', 'entity types', 'sample', 'demo', 'reset', 'calendar', 'dates', 'story time', 'months', 'era', 'year', 'D1', 'language', 'turkish', 'translate', 're-phrase', 'rephrase', 'timelines', 'branch', 're-run review', 'rerun', 'resume'],
  },
  {
    slug: 'agents-api',
    group: 'studio',
    title: 'Agents & API',
    summary: 'Create API tokens and connect an AI agent or MCP client to this project, to read canon, run checks and propose candidates. A person decides what becomes canon.',
    where: 'Account menu → **Studio settings** → **Agents**',
    shot: { name: 'mcp', alt: 'The Agents & API tab with the token name field and the Propose only and Full access choices.' },
    see: [
      { label: 'API tokens', text: 'Create a token, see your active tokens (name, prefix, access, created, last used) and revoke them.' },
      { label: 'What it may do', text: '**Propose only** reads, proposes and runs AI checks; nothing it does becomes canon. **Full access: edits as you** can also make editorial edits (documents, pages, notes, the Library). Neither decides canon. Fixed when the token is made.' },
      { label: 'Connect your agent', text: 'Ready-made setup for **Muse Code (Meta)**, **Claude Code**, **Cursor** and **Other client**, plus a small script for your own code on the Meta Model API. Your new token is filled in.' },
      { label: 'What your agent can do', text: 'Every tool, grouped: read canon, read sources, check, read the rest of the project, propose and run checks, edit.' },
      { label: 'Try asking', text: 'Example requests to paste into your agent.' },
    ],
    tasks: [
      {
        title: 'Create a token',
        steps: [
          'Type a **Token name** that says which agent or machine uses it.',
          'Under **What it may do**, choose **Propose only** or **Full access: edits as you**.',
          'Click **Create token**.',
          'Click **Copy token** now: it starts with `sb_`, is shown once and is stored only as a hash.',
        ],
      },
      {
        title: 'Connect your agent',
        steps: [
          'Under **Connect your agent**, pick your client’s tab.',
          'Click **Copy** and paste the config or command where the tab says.',
          'The agent reaches the project at its `/mcp` address (Streamable HTTP), with the token in the `Authorization: Bearer` header.',
        ],
      },
      {
        title: 'Revoke a token',
        steps: [
          'Click **Revoke** on the token.',
          'Click **Revoke** again to confirm, or **Keep** to cancel; it stops working at once.',
        ],
      },
    ],
    sections: [
      {
        title: 'Propose only vs full access',
        points: [
          'Both levels read everything in the project: canon, sources and their history, entities, conflicts, changes, tasks, notes, research notes, conversations, the audit trail.',
          'Propose only adds proposals and AI runs, and nothing it does becomes canon: add a candidate to Review, propose a change and re-run its impact, promote a research note to a candidate, start and post in Ask conversations, ask the AI critic, re-extract a document, scan for conflicts, and run a continuity check or research.',
          'A proposed candidate must quote an imported document word for word; it waits in Review marked "Agent proposal".',
          'Full access adds the editorial work your role allows, made as you and shown "via agent" in the audit trail: import and write documents, drafts, notes, tasks, entity pages (not merges), library folders and tags, images, project settings (the language too) and entity types, timelines, share links, and renaming conversations.',
          'An agent with full access can set a document’s type, choose a chapter or scene’s state and add a World label. Ask it to add a draft to a folder of chapters and it becomes a chapter automatically. With no type given, the agent follows the folder’s shared type or uses Notes if there’s no single type to follow. A new version keeps its type.',
          'Only you or another editor can make a change that would close candidates waiting in Review. The agent leaves those documents unchanged. See [Set a document’s type](/help/library).',
          'No level decides canon. Agents read canon, check facts and propose; a person decides in CanonTracker: accepting, editing or rejecting candidates, adding a fact straight to canon, deciding and reverting changes, judging conflicts and their severity, re-checking citations and merging entities. An agent that asks for one is refused.',
          'If canon has nothing, the agent is told "unknown"; it never gets invented sources.',
        ],
      },
      {
        title: 'Tool names and protocol',
        points: [
          'Every tool name starts with `ct_`, for example `ct_ask` or `ct_get_entity`. They were renamed on 4 December 2026; before that they started with `sb_`.',
          'Agents that still call an `sb_…` name keep working until 18 December 2026, and the old names aren’t listed. After that the call is refused with a message that names the new tool. Update your agent’s prompts or allow-lists to the `ct_…` names.',
          'The token itself still starts with `sb_`; only tool names changed.',
          'Each tool says whether it only reads and whether an action deletes or overwrites something, so agent apps can ask for approval only when it matters. A tool with any write action is never marked read-only. Saving a document is a new version, not an overwrite.',
          'Agent apps built on the newest MCP protocol version connect to the same `/mcp` address; apps on older versions keep working as before. Nothing changes in your token or setup.',
        ],
      },
      {
        title: 'Limits',
        points: [
          'A token belongs to you, works for one project (the one open when you made it) and always has your current role.',
          'Your role still applies: a viewer’s token reads and posts in Ask conversations (as viewers can in the app), but can’t propose or edit, whatever its level.',
          'Each token can make 120 tool calls a minute; AI tools also count toward your own hourly limits.',
          'Clients that support MCP prompts get two ready-made tasks: **Brief me on an entity** and **Continuity-check a scene**.',
          'Agent runs show in [Agent activity](/help/agent-activity), for site admins, with the model id, like any AI run.',
        ],
      },
      {
        title: 'What agents can’t do',
        text: 'Use the app for these: every canon decision (Review, including **Reopen**, Conflicts, Changes, re-checks, merges, moving accepted canon to another timeline), re-phrasing candidates and translating canon, setting the story calendar, a review re-run, your account, studios, team changes (roles, removing members, invites), API tokens, accepting invites, loading a sample (it replaces the project), audio uploads and dictation, and file downloads (portraits, images, audio, EPUB).',
      },
    ],
    roles: [
      { role: 'Everyone', can: 'Create and revoke their own tokens. A token can do what its owner’s role allows, within its access level.' },
      { role: 'Viewer', can: 'Tokens read the project and post in Ask conversations, like a viewer in the app.' },
      { role: 'Editor and up', can: 'Propose only tokens read, propose and run AI checks; full-access tokens also make editorial edits, as you. Canon decisions stay with people.' },
    ],
    related: ['agent-activity', 'review', 'candidates-and-canon', 'roles'],
    keywords: ['mcp', 'api', 'token', 'agent', 'integration', 'claude code', 'cursor', 'muse code', 'bearer', 'propose', 'full access', 'via agent'],
  },
  {
    slug: 'roles',
    group: 'concepts',
    title: 'Roles and permissions',
    summary: 'What owners, admins, editors and viewers can do in a studio and its projects.',
    where: 'Roles are set per studio on **Team**. Your own role is on **Profile**.',
    sections: [
      {
        title: 'How roles work',
        points: [
          'A role belongs to a studio and applies to every project in it.',
          'Each role can do everything the role below it can.',
          'An owner or admin sets roles on [Team](/help/team); an invite link carries the role it was made with.',
        ],
      },
      {
        title: 'Viewer',
        text: 'Reads everything and asks; changes nothing.',
        points: [
          'Read every page of a project: Library, documents, canon, entities, conflicts, changes, tasks, notes, research notes and the audit log.',
          'Ask canon questions and post in any conversation in Ask, in canon or research mode, and run a continuity check from Ask.',
          'Dictate into Ask with the microphone (nothing is stored).',
          'Export the story bible: Markdown, print and PDF, and EPUB.',
          'Make an API token that reads only, and leave the studio.',
        ],
      },
      {
        title: 'Editor',
        text: 'Does the canon work.',
        points: [
          'Import, write and record sources, and re-extract candidates.',
          'Accept, edit, reject or reopen candidates in Review, add facts from the reader and run the AI critic.',
          'Decide conflicts, propose, apply and revert changes, and confirm re-checks.',
          'Edit and merge entity pages, edit the project’s entity types, write notes, organise the Library, and rename conversations.',
          'Set the project’s language, re-phrase candidates and translate canon; set its story calendar; add timelines and put documents, candidates and canon on them.',
          'Run Research and continuity checks, and create or turn off share links.',
          'Agent tokens can propose; full-access tokens also make editorial edits. Only people decide canon.',
        ],
      },
      {
        title: 'Admin',
        text: 'Runs the studio and its projects.',
        points: [
          'Rename the studio.',
          'Create projects and change their name, medium, art style, research profile and conflict severity defaults.',
          'Load a sample or demo set into a project; this replaces its content.',
          'Invite people with any role but owner, change roles and remove members (not owners).',
        ],
      },
      {
        title: 'Owner',
        text: 'Everything, including the owners.',
        points: [
          'Only owners can invite, promote, demote or remove an owner.',
          'A studio always keeps at least one owner, so the last owner can’t leave or be demoted.',
          'Only owners can run **Re-run review** on a project, and **Resume** it. See [Projects](/help/projects).',
        ],
      },
      {
        title: 'What stays true for every role',
        points: [
          'The AI and agents only propose. Nothing becomes canon without a person’s decision in CanonTracker; no agent token can make one.',
          'Every decision is logged under the person who made it. Removed members are never deleted, so their names stay in the audit log.',
        ],
      },
    ],
    roles: [
      { role: 'Owner', can: 'Everything, including managing owners and the studio.' },
      { role: 'Admin', can: 'Manages the team and projects, and can load sample data.' },
      { role: 'Editor', can: 'Imports sources, reviews candidates, decides conflicts and changes.' },
      { role: 'Viewer', can: 'Reads canon, asks questions, posts in conversations and exports. Can’t change canon or sources.' },
    ],
    related: ['team', 'profile', 'projects', 'agents-api', 'candidates-and-canon'],
    keywords: ['permissions', 'access', 'owner', 'admin', 'editor', 'viewer', 'read only', 'who can'],
  },
  {
    slug: 'site-settings',
    group: 'studio',
    title: 'Site settings',
    summary: 'For whoever runs a CanonTracker server: the AI models, system prompts, prices and plans, with a change log.',
    where: 'Account menu → **Site settings** (only for site admins)',
    see: [
      { label: 'Who sees it', text: 'Site admins only: the accounts the server lists by user id (shown under **Your user id** on [Profile](/help/profile)). It is not a studio role; owners and admins of a studio don’t see it.' },
      { label: 'Models', text: 'The **Model** each AI feature calls (extraction, Ask, world-rule checks, AI critic, research, continuity check, images, voice transcription), picked from the list your AI connection serves, and its **Effort** where it has one. When the list says which efforts a model has, only those are offered. Each feature shows the price in force and where it comes from. **Refresh list** asks the connection for its models again; if that fails, the last list stays and the error is shown. You don’t have to refresh for a model the connection starts serving later: its price is fetched the first time it’s used, or when you save it here.' },
      { label: 'System prompts', text: 'The **Code default** next to your **Override**. An override is used on every live AI call for that feature.' },
      { label: 'Prices', text: 'What each model costs, in USD: per 1M input and output tokens, per image and per audio minute. Prices come from the AI connection’s model list when it gives them (shown under each field); a value you type overrides that one field. A model with no price from either reads **Not priced**. A price of $0 is real: the connection lists that model as free. With **AI wallet: charge studios** on, an AI call to a model without a price is refused: people see “AI isn’t available right now”, and you see which model needs one.' },
      { label: 'Plans', text: 'Monthly prices and included model cost for Free (each month), Individual and Team, the team seat limit, the monthly prices of Team’s 2x and 5x AI limit add-ons (left empty, an add-on isn’t offered anywhere), the margin credits bought earlier still convert at, and Stripe Tax.' },
      { label: 'Waitlist', text: 'Everyone who left their e-mail while sign-up was closed, newest first, with their name and studio if they gave them. **Download CSV** saves the list.' },
      { label: 'Change log', text: 'Every save, reset and restore with who, when, and the old and new value, newest first.' },
    ],
    tasks: [
      {
        title: 'Switch a feature to another model',
        steps: [
          'Open **Site settings** from the account menu; **Models** is the first tab.',
          'Pick the new **Model** for the feature from the list, or choose **Other…** and type its id. Pick its **Effort** if it has one, and click **Save**. The next AI call uses it.',
          'Click **Test** to make one tiny call with the saved model on its connection: it says whether the connection answered, or shows the provider’s error. The call is logged and costed like any other. Images and voice have no test.',
          'To go back, click **Reset**; the defaults are shown under the fields.',
        ],
      },
      {
        title: 'Override a price',
        steps: [
          'Open the **Prices** tab. Each field shows the connection’s price under it. An aiproxy combo is priced like the model behind it; the connection lists that model\'s price.',
          'Type the price you want to use instead in one or more fields and click **Save override**. Fields you leave blank keep the connection’s price.',
          'Click **Clear override** to go back to the connection’s prices.',
        ],
      },
      {
        title: 'Override a system prompt',
        steps: [
          'Open the **System prompts** tab.',
          'Click **Start from the default** to copy the code’s prompt into the editor, then change it.',
          'Click **Save override**. Agent activity shows the prompt version with `+o` and a short hash, so runs on your override stand apart.',
          'Click **Reset to default** to use the code’s prompt again.',
        ],
      },
      {
        title: 'Undo a change',
        steps: [
          'Open the **Change log** tab.',
          'Find the change and click **Restore…**. The restore is logged too.',
        ],
      },
    ],
    sections: [
      { title: 'Checked before saving', points: ['A model id can’t be empty or contain spaces. A typed id is not checked against the connection’s list: if the connection doesn’t serve it, that feature’s calls fail.', 'Prices and amounts can’t be negative.', 'The credit margin is between 0% and 500%.', 'A value that fails a check is not saved, and the message says why.'] },
    ],
    roles: [
      { role: 'Site admin', can: 'See and change every site setting, and restore old values.' },
      { role: 'Everyone else', can: 'Nothing: the page doesn’t exist for them.' },
    ],
    related: ['agent-activity', 'metrics', 'settings'],
    keywords: ['admin', 'models', 'system prompt', 'prices', 'plans', 'margin', 'trial', 'add-on', '2x limit', 'stripe tax', 'waitlist', 'change log', 'site admin'],
  },
] satisfies HelpPage[]
