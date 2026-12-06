// Plan prices and seats for the public /pricing page, from site settings. Nothing about any studio, and no included-AI or trial
// amount: the plans' AI is described as usage, not dollars. team_addons: Team's 2x / 5x AI limit add-ons a site admin priced (c166;
// an unpriced one is left out, never shown with an invented price). No credit purchase is sold any more.
export default defineEventHandler(() => ({ plans: publicPlans(), team_addons: teamAddonPrices() }))
