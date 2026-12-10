/* ============================================================================
   Icon Pools Team app: Spencer's morning to-do email
   A second file in the SAME Google Apps Script project as note-emails.gs
   (it uses the same SECRET script property). Weekdays around 6 AM Central it
   emails the to-do list for the next two weeks, overdue items first.
   The list is the copy the app saves whenever an Owner or Administrator has
   the Production Board or the To-do tab open; the email says when that was.

   SETUP (once, signed in to the app's Gmail account)
   1. Open the "Icon Pools note emails" project at script.google.com.
   2. Click + next to Files > Script. Name it morning-todo. Delete what's there,
      paste this whole file, and click Save.
   3. At the top, choose setUpMorningEmail in the function menu and click Run.
      Allow access when Google asks (Advanced > Go to ... if it warns).
      That creates the daily timer. Run it only once.
   4. Optional check: choose morningTodoEmail and click Run to send one now
      (it skips Saturdays and Sundays, so test on a weekday).
   ========================================================================== */

const TODO_TO = "spencer@iconpoolskc.com";
const TODO_TZ = "America/Chicago";
const TODO_APP_URL = "https://icon-pools-team.kelly-b05.workers.dev";
// The app's Supabase address and publishable key (the same public values as the app's config.js)
const TODO_SUPABASE_URL = "https://ctsbnjpwfnwcxiqxxnzd.supabase.co";
const TODO_SUPABASE_KEY = "sb_publishable_g23pJWofsvKAJCLaKn2Wcw_Dw_gHepx";

function morningTodoEmail() {
  const dayNum = Number(Utilities.formatDate(new Date(), TODO_TZ, "u"));   // 1 = Monday ... 7 = Sunday
  if (dayNum >= 6) return;                                                // no email Saturday or Sunday

  const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
  const headers = { apikey: TODO_SUPABASE_KEY };
  if (/^eyJ/.test(TODO_SUPABASE_KEY)) headers.Authorization = "Bearer " + TODO_SUPABASE_KEY;
  const res = UrlFetchApp.fetch(TODO_SUPABASE_URL + "/rest/v1/rpc/todo_digest_get", {
    method: "post", contentType: "application/json", headers: headers,
    payload: JSON.stringify({ p_secret: secret }), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error("Couldn't read the to-do list: " + res.getContentText());
  const data = JSON.parse(res.getContentText());
  const items = data.items || [];

  const today = Utilities.formatDate(new Date(), TODO_TZ, "yyyy-MM-dd");
  const end = Utilities.formatDate(new Date(Date.now() + 13 * 86400000), TODO_TZ, "yyyy-MM-dd");
  const overdue = items.filter(x => x.due < today);
  const coming = items.filter(x => x.due >= today && x.due <= end);
  const nice = d => Utilities.formatDate(new Date(d + "T12:00:00"), TODO_TZ, "EEE MMM d");
  const line = x => "  [ ] " + x.action + " (" + x.pool + ", " + x.step + ")";

  let body = "";
  if (overdue.length) {
    body += "OVERDUE\n" + overdue.map(x => line(x) + "  due " + nice(x.due)).join("\n") + "\n\n";
  }
  const byDay = {};
  coming.forEach(x => { (byDay[x.due] = byDay[x.due] || []).push(x); });
  Object.keys(byDay).sort().forEach(d => {
    body += (d === today ? "TODAY, " : "") + nice(d).toUpperCase() + "\n" + byDay[d].map(line).join("\n") + "\n\n";
  });
  if (!overdue.length && !coming.length) body += "Nothing due in the next two weeks.\n\n";
  const asOf = data.saved_at ? Utilities.formatDate(new Date(data.saved_at), TODO_TZ, "EEE MMM d, h:mm a") : "never";
  body += "List as of " + asOf + " (updates whenever the Production Board or To-do tab is open).\n" +
          "Tick items off in the app: Construction > To-do\n" + TODO_APP_URL;

  MailApp.sendEmail({
    to: TODO_TO,
    subject: "To-do list for " + nice(today) + (overdue.length ? " (" + overdue.length + " overdue)" : ""),
    name: "Icon Pools App",
    body: body
  });
}

// Run once: sends morningTodoEmail every day around 6 AM Central (it skips weekends itself).
function setUpMorningEmail() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "morningTodoEmail")
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("morningTodoEmail").timeBased().everyDays(1).atHour(6).inTimezone(TODO_TZ).create();
}
