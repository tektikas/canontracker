// Pages whose URL carries a secret (card c133): an admin invite (/join/<token>), a studio invite (/invite/<token>), a share link
// (/share/<token>), a password reset link (/reset-password/<token>) and e-mail confirmation (/verify-email?token=). They are
// never cached, indexed or sent on as a referrer (server/middleware/secret-links.ts, server/middleware/share.ts) and analytics
// never sees them (app/app.vue).
export const SECRET_LINK_PAGE = /^\/(?:join|invite|share|reset-password)\/|^\/verify-email(?:[/?#]|$)/
export const isSecretLinkPage = (path: string) => SECRET_LINK_PAGE.test(path)

/**
 * Umami's data-before-send hook, as an inline script (app/app.vue): drops a page view of a secret-link page, and blanks a referrer
 * that is one, so a visit that started from a link never sends the token, even after client-side navigation.
 */
export const ANALYTICS_FILTER = 'ctAnalyticsFilter'
export const ANALYTICS_FILTER_SCRIPT = `window.${ANALYTICS_FILTER}=function(t,p){var r=${SECRET_LINK_PAGE.toString()},f=function(u){try{return r.test(new URL(u,location.origin).pathname)}catch(e){return true}};if(!p)return p;if(p.url&&f(p.url))return false;if(p.referrer&&f(p.referrer))p.referrer='';return p}`
