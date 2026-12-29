// Consent for the one optional thing on this site: the host's visitor statistics.
// Lovable injects its statistics script into every page; we cannot remove it. In December 2026
// that is /__l5e/events.<hash>.js ("lovable-user-app-events"), which posts page views, visit
// length, page speed, errors and clicks to /__l5e/trackevents (by fetch or sendBeacon), and can
// load an rrweb screen recorder from /__l5e/rrweb-record.js that uploads to /__l5e/replay. Its
// addresses can be moved with data-track-url, data-replay-url and data-replay-script-url on its
// script tag. Before it, the host injected /~flock.js, which posted to /~api/analytics and kept
// a session-id cookie.
//
// GATE_SCRIPT runs first, inline in <head>, and holds all of that at the network:
// - statistics (any path with /__l5e/, /~api/analytics, or the tag's data-track-url) go out only
//   while the stored choice is "Accept all", checked on every request, so a choice or a
//   withdrawal counts at once, without a reload;
// - nothing personal leaves in them: every report is parsed and every address in it rewritten
//   before it goes (see "Scrubbing" below); a report that cannot be parsed and rewritten is
//   dropped;
// - session replay (/__l5e/replay, /__l5e/rrweb*, or the tag's data-replay-url and
//   data-replay-script-url) never goes out and its recorder script is never inserted, even after
//   "Accept all": this site holds data about people's sex lives and orientation (Art. 9 GDPR),
//   and a screen recording of it is out of the question;
// - the old session-id cookie is never written before "Accept all".
// It also tells the script, the way Google Consent Mode does, that statistics are denied until
// "Accept all" (the script reads window.dataLayer). That only makes the script hold back some
// events itself; the network block is the guarantee.
// The choice is stored in localStorage, which is strictly necessary to remember it
// (§ 25 (2) TDDDG).
//
// Scrubbing. The script's reports carry addresses in url_path (page views, clicks, page speed,
// load errors), referrer_host and referrer_path (page views), url_host (load errors), filename,
// message and stack (errors) and the context of an error our app reports (its route). It sends
// no page title and no link address or text of what was tapped. The gate walks the whole report
// (every event of a batch, every nested object) and rewrites every string:
// - a "#..." is always dropped (on /together/c/<code> it holds the whole result);
// - of a query only utm_* stays (?r= on /waitlist and ?next= on /signin carry the result);
// - a path on this site becomes its route pattern (/together/c/:code, /join/:token, ...), from
//   STAT_ROUTES below, which a test keeps equal to src/routes; a build file (/assets/<name>) stays;
//   an unknown path keeps only a known first segment and the rest becomes :x; on
//   togethertest.org the test's pages have short addresses (/ is /together, /ai is /together/ai,
//   /c/<card> is /together/c/:code: TOGETHER_SHORT_PAGES) and are reported as those routes, and an
//   unknown first segment there is a kept result's name and becomes :name;
// - an address on another site keeps only its origin, and a referrer from another site loses its
//   path.

/**
 * Every page address of the site as a route pattern, one per file in src/routes
 * (consent.test.ts fails when they differ). A statistics report shows only these.
 */
export const STAT_ROUTES = [
  "/",
  "/about",
  "/account",
  "/admin",
  "/affiliate",
  "/age-de.xml",
  "/age.xml",
  "/auth/confirm",
  "/auth/confirm/:next",
  "/bluesky",
  "/browse",
  "/browse/:profileId",
  "/chats",
  "/chats/:conversationId",
  "/cookies",
  "/forgot-password",
  "/impressum",
  "/invite",
  "/invite/:code",
  "/join/:token",
  "/likes",
  "/llms.txt",
  "/mcp",
  "/miracle.xml",
  "/oauth-client-metadata.json",
  "/odp-app.json",
  "/odp-client-metadata.json",
  "/open-dating",
  "/password-check/:prefix",
  "/prices",
  "/privacy",
  "/profile",
  "/profile/new",
  "/protocol",
  "/reset-password",
  "/safety",
  "/signin",
  "/telegram",
  "/terms",
  "/together",
  "/together/a",
  "/together/ai",
  "/together/c",
  "/together/c/:code",
  "/together/card/:code",
  "/together/chart",
  "/together/confirm/:token",
  "/together/impressum",
  "/together/mcp",
  "/together/mine",
  "/together/r",
  "/together/s",
  "/together/science",
  "/together/u/:name",
  "/waitlist",
  "/waitlist/confirm/:token",
  "/waitlist/leave/:token",
  "/welcome",
] as const;

/**
 * The first words of the Together Test's pages that togethertest.org shows without /together
 * (SHORT_PAGES in src/closed/together/together-address.ts, which a test keeps equal to this).
 */
export const TOGETHER_SHORT_PAGES = ["a", "ai", "c", "chart", "impressum", "r", "science"] as const;

// fixed routes before the ones with a parameter, so a fixed one always wins
const GATE_ROUTES = [...STAT_ROUTES].sort((a, b) => a.split(":").length - b.split(":").length);

export const CONSENT_KEY = "cherishly-consent";
export const CONSENT_EVENT = "cherishly-consent-open";
/** Fired on window after the choice was stored in this tab, so a part that keeps something only with "Accept all" can follow it at once. */
export const CONSENT_CHANGED_EVENT = "cherishly-consent-changed";
/**
 * Which wording the stored choice was given under. "Accept all" gave before the banner named the
 * remembering of whose link brought a visitor (marker absent) does not cover it; a choice stored
 * now carries "2". Strictly necessary to remember what the choice covers (§ 25 (2) TDDDG).
 */
export const CONSENT_VERSION_KEY = "cherishly-consent-v";
export const CONSENT_VERSION = "2";
export type Consent = "all" | "essential";

export const GATE_SCRIPT = `(function(){
var K=${JSON.stringify(CONSENT_KEY)},w=window,d=document;
function ok(){try{return localStorage.getItem(K)==="all"}catch(e){return false}}
function at(u){if(u==null||u==="")return "";try{var x=new URL(String(u),location.href);return x.origin+x.pathname}catch(e){return String(u)}}
function cls(u){var p=at(u);if(!p)return 0;
if(/\\/__l5e\\/(replay|rrweb)/.test(p))return 2;
var c=/\\/__l5e\\/|\\/~api\\/analytics/.test(p)?1:0,s=d.querySelectorAll("script[data-track-url],script[data-replay-url],script[data-replay-script-url]");
function is(e,n){var v=at(e.getAttribute(n));return v!==""&&v===p}
for(var i=0;i<s.length;i++){if(is(s[i],"data-replay-url")||is(s[i],"data-replay-script-url"))return 2;if(is(s[i],"data-track-url"))c=1}
return c}
var RT=${JSON.stringify(GATE_ROUTES)},HO=["cherishly.love","togethertest.org"],TS=${JSON.stringify(TOGETHER_SHORT_PAGES)};
function bare(h){return String(h||"").toLowerCase().replace(/:\\d+$/,"").replace(/^www\\./,"")}
function ours(h){h=bare(h);return h!==""&&(h===bare(location.hostname)||HO.indexOf(h)!==-1)}
function rp(p,h){var a=p.split("/"),s=[],i,j,r,f1=false;for(i=0;i<a.length;i++)if(a[i]!=="")s.push(a[i]);
if(bare(h)==="togethertest.org"&&(!s.length||TS.indexOf(s[0].toLowerCase())!==-1))s.unshift("together");
if(!s.length)return "/";
if(/^\\/assets\\/[\\w-]+(\\.[\\w-]+)*(:\\d+)*$/.test(p))return p;
for(i=0;i<RT.length;i++){r=RT[i].split("/").slice(1);if(r.length===1&&r[0]==="")r=[];
if(r.length&&r[0].toLowerCase()===s[0].toLowerCase())f1=true;
if(r.length!==s.length)continue;
for(j=0;j<r.length;j++)if(r[j].charAt(0)!==":"&&r[j].toLowerCase()!==s[j].toLowerCase())break;
if(j===r.length)return RT[i]}
var t=f1?"/"+s[0].toLowerCase():bare(h)==="togethertest.org"?"/:name":"/:x";
return s.length===1?t:t+"/:x"}
function qs(x){var o=[],a=x.split(/[&;]/),i,k;for(i=0;i<a.length;i++){k=a[i].split("=")[0];try{k=decodeURIComponent(k)}catch(e){}if(/^utm_[a-z_]*$/i.test(k))o.push(a[i])}return o.length?"?"+o.join("&"):""}
function sp(raw,h){var i=raw.search(/[?#]/),p=i<0?raw:raw.slice(0,i),q="",e;
if(i>=0&&raw.charAt(i)==="?"){e=raw.indexOf("#",i);q=qs(raw.slice(i+1,e<0?raw.length:e))}
return rp(p,h)+q}
function su(u){var x;try{x=new URL(u)}catch(e){return ""}
if(!ours(x.hostname))return x.origin==="null"?"":x.origin;
return x.origin+sp(x.pathname+x.search,x.hostname)}
var TX=/(https?:\\/\\/[^\\s"'<>()\\[\\]{}]+)|(^|[\\s"'(=,;:\\[{])(\\/[^\\s"'<>()\\[\\]{}]*)/g;
function st(v,h){return v.replace(TX,function(m,u,pre,p){return u?su(u):pre+sp(p,h)})}
function wk(v,h,dp){if(dp>32)throw 0;
if(typeof v==="string")return st(v,h);
if(!v||typeof v!=="object")return v;
var o,i,k,x,rh=v.referrer_host,uh=v.url_host;
if(Object.prototype.toString.call(v)==="[object Array]"){o=[];for(i=0;i<v.length;i++)o.push(wk(v[i],h,dp+1));return o}
o={};
for(k in v)if(Object.prototype.hasOwnProperty.call(v,k)){x=v[k];
if(typeof x==="string"&&(k==="referrer_host"||k==="url_host"))o[k]=/[\\/?#@\\s]/.test(x)?"":x;
else if(typeof x==="string"&&k==="referrer_path")o[k]=x===""?"":typeof rh==="string"&&ours(rh)?sp(x,rh):"";
else if(typeof x==="string"&&k==="url_path"&&typeof uh==="string")o[k]=ours(uh)?sp(x,uh):null;
else o[k]=wk(x,h,dp+1)}
return o}
function sb(t){var o;try{o=JSON.parse(t)}catch(e){return null}
if(!o||typeof o!=="object")return null;
try{return JSON.stringify(wk(o,location.hostname,0))}catch(e){return null}}
function res(n){try{return new Response(null,{status:n})}catch(e){}}
var L=w.dataLayer=w.dataLayer||[];
L.push(["consent","default",{analytics_storage:"denied",ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"}]);
if(ok())L.push(["consent","update",{analytics_storage:"granted"}]);
w.addEventListener("storage",function(e){if(e.key===K||e.key===null)w.dataLayer.push(["consent","update",{analytics_storage:ok()?"granted":"denied"}])});
try{
var cd=Object.getOwnPropertyDescriptor(Document.prototype,"cookie");
Object.defineProperty(d,"cookie",{configurable:true,
get:function(){return cd.get.call(d)},
set:function(v){v=String(v);if(!ok()&&/^\\s*session-id=/.test(v)&&!/max-age=0/i.test(v))return;cd.set.call(d,v)}});
}catch(e){}
var X=XMLHttpRequest.prototype,o=X.open,s=X.send;
X.open=function(m,u){this.__plUrl=u;return o.apply(this,arguments)};
X.send=function(bd){var c=cls(this.__plUrl),t;if(c===2)return;
if(c===1){if(!ok()||typeof bd!=="string")return;t=sb(bd);if(t===null)return;return s.call(this,t)}
return s.apply(this,arguments)};
if(w.fetch){var f=w.fetch;w.fetch=function(i,n){var u=i&&typeof i==="object"&&typeof i.url==="string"?i.url:i,c=cls(u),me=this,bd=n&&n.body;
if(c===2)return Promise.resolve(res(403));
if(c===1){if(!ok()||u!==i)return Promise.resolve(res(204));
var go=function(t){var t2=sb(t),m={},k;if(t2===null)return res(204);for(k in n)m[k]=n[k];m.body=t2;return f.call(me,i,m)};
if(typeof bd==="string")return Promise.resolve(go(bd));
if(bd&&typeof bd.text==="function")return bd.text().then(go,function(){return res(204)});
return Promise.resolve(res(204))}
return f.apply(this,arguments)}}
var N=navigator;if(N.sendBeacon){var b=N.sendBeacon;N.sendBeacon=function(u,bd){var c=cls(u),t;if(c===2)return true;
if(c===1){if(!ok())return true;if(typeof bd!=="string")return false;t=sb(bd);if(t===null)return true;return b.call(N,u,t)}
return b.apply(N,arguments)}}
try{
var S=HTMLScriptElement.prototype,sd=Object.getOwnPropertyDescriptor(S,"src"),sa=S.setAttribute;
Object.defineProperty(S,"src",{configurable:true,enumerable:true,get:sd.get,set:function(v){if(cls(v)===2)return;sd.set.call(this,v)}});
S.setAttribute=function(n,v){if(String(n).toLowerCase()==="src"&&cls(v)===2)return;return sa.apply(this,arguments)};
}catch(e){}
})();`;

export function readConsent(): Consent | null {
  try {
    const v = localStorage.getItem(CONSENT_KEY);
    return v === "all" || v === "essential" ? v : null;
  } catch {
    return null;
  }
}

/** Whether the stored choice is "Accept all" given under the wording that names remembering whose link brought you. */
export function consentCoversVia(): boolean {
  try {
    return readConsent() === "all" && localStorage.getItem(CONSENT_VERSION_KEY) === CONSENT_VERSION;
  } catch {
    return false;
  }
}

/** Tells the host's statistics script the choice, in Google Consent Mode's words. */
function tellConsentMode(choice: Consent) {
  const w = window as Window & { dataLayer?: unknown[] };
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push([
    "consent",
    "update",
    { analytics_storage: choice === "all" ? "granted" : "denied" },
  ]);
}

export function saveConsent(choice: Consent) {
  try {
    localStorage.setItem(CONSENT_KEY, choice);
    localStorage.setItem(CONSENT_VERSION_KEY, CONSENT_VERSION);
  } catch {
    // storage blocked: the banner simply asks again next time
  }
  tellConsentMode(choice);
  if (choice === "essential") {
    // withdrawing is as easy as agreeing: drop the old statistics cookie at once
    document.cookie = "session-id=; Max-Age=0; path=/; secure";
  }
  window.dispatchEvent(new Event(CONSENT_CHANGED_EVENT));
}

export function openConsentSettings() {
  window.dispatchEvent(new Event(CONSENT_EVENT));
}
