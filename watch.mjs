// Runs on GitHub every few minutes (.github/workflows/watch.yml). It looks at the bot's last sign of life (beat.json on the branch "beat"):
//   - none for more than 6 minutes: one Telegram message "the bot is DOWN", and from then on it answers your messages there itself
//   - signs of life again: one message "the bot is back"
// It only reads that one file and writes to one Telegram chat.
const STALE_MS = 6 * 60_000, ASK_MAX_S = 30 * 60, BUTTON = { keyboard: [[{ text: 'Status' }]], resize_keyboard: true, is_persistent: true };
const ago = (ms) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 1 ? 'less than a minute' : m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const at = (t, now, tz) => { const o = { timeZone: tz || 'Europe/Zurich' }, d = new Date(t), time = d.toLocaleTimeString('en-GB', { ...o, hour: '2-digit', minute: '2-digit' }); return d.toLocaleDateString('en-GB', o) === new Date(now).toLocaleDateString('en-GB', o) ? `today ${time}` : `${d.toLocaleDateString('en-GB', { ...o, day: 'numeric', month: 'short' })}, ${time}`; };
const body = (text) => String(text || '').split('\n').slice(1).join('\n').trim();

export async function unseal(key, { iv, ct }) {
  const raw = (s) => new Uint8Array(Buffer.from(s, 'base64')), k = await crypto.subtle.importKey('raw', new Uint8Array(Buffer.from(key, 'base64url')), 'AES-GCM', false, ['decrypt']);
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw(iv) }, k, raw(ct))));
}
export function downText(beat, last, now) {
  const rest = body(last?.text);
  return `🔴 <b>The bot is DOWN</b>\nno sign of life since ${at(beat.t, now, last?.tz)} (${ago(now - beat.t)})\nThe Mac is off, asleep or has no internet.` + (rest ? `\n\nThe last thing it reported:\n${rest}` : '');
}
// beat: the file from the bot (or null). state: what this check remembered last time. tg(method, body): Telegram. save(state): remember.
export async function run({ now, beat, state, key, chat, tg, save, page }) {
  if (!beat?.t) return 'no sign of life on record yet';
  const stale = now - beat.t > STALE_MS, last = await unseal(key, beat).catch(() => null);
  const link = page ? { inline_keyboard: [[{ text: 'Open the status page', url: page }]] } : BUTTON;
  const say = (text, markup = BUTTON) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
  if (stale && !state.down) { await say(downText(beat, last, now), link); await save({ ...state, down: true, since: beat.t }); state = { ...state, down: true }; }
  else if (!stale && state.down) { await say(`🟢 <b>The bot is back</b>\nit was away for ${ago(beat.t - (state.since || beat.t))}` + (body(last?.text) ? `\n\n${body(last.text)}` : '')); await save({ ...state, down: false, since: null }); return 'back'; }
  if (!stale) return 'alive';
  // down: the bot cannot hear you, so this check answers the messages you sent it in the meantime (one answer, however many you sent)
  const ups = await tg('getUpdates', { timeout: 0, allowed_updates: ['message'] }).catch(() => []); if (!ups?.length) return 'down';
  const mine = ups.some(({ message: m }) => m && m.chat?.type === 'private' && String(m.chat.id) === String(chat) && !m.from?.is_bot && now / 1000 - (m.date || 0) < ASK_MAX_S);
  await tg('getUpdates', { offset: Math.max(...ups.map((u) => u.update_id)) + 1, timeout: 0 }).catch(() => {});   // tick them off
  if (mine) await say(downText(beat, last, now), link);
  return mine ? 'down, answered' : 'down';
}

// ---- on GitHub ----
if (process.env.GITHUB_ACTIONS && process.argv[1]?.endsWith('watch.mjs')) {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY: repo, TG_TOKEN, TG_CHAT, PAGE_KEY, PAGE_URL } = process.env;
  const gh = async (method, path, json, raw) => { const r = await fetch(`https://api.github.com/repos/${repo}${path}`, { method, headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'content-type': 'application/json' }, body: json ? JSON.stringify(json) : undefined }); if (r.status === 404) return null; if (!r.ok) throw new Error(`GitHub said ${r.status} for ${path.split('?')[0]}`); return raw ? r.text() : r.json(); };
  const tg = async (method, json) => { const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }), j = await r.json(); if (!j.ok) throw new Error('Telegram said: ' + (j.description || r.status)); return j.result; };
  const beatRaw = await gh('GET', '/contents/beat.json?ref=beat', null, true), old = await gh('GET', '/contents/state.json?ref=state');
  const state = old ? JSON.parse(Buffer.from(old.content, 'base64').toString('utf8')) : {};
  const save = async (s) => {   // the memory of this check: one small file on its own branch
    const content = Buffer.from(JSON.stringify(s)).toString('base64');
    if (old) return gh('PUT', '/contents/state.json', { message: 'state', content, branch: 'state', sha: old.sha });
    const tree = await gh('POST', '/git/trees', { tree: [{ path: 'state.json', mode: '100644', type: 'blob', content: JSON.stringify(s) }] }), commit = await gh('POST', '/git/commits', { message: 'state', tree: tree.sha, parents: [] });
    await gh('POST', '/git/refs', { ref: 'refs/heads/state', sha: commit.sha });
  };
  const out = await run({ now: Date.now(), beat: beatRaw ? JSON.parse(beatRaw) : null, state, key: PAGE_KEY, chat: TG_CHAT, tg, save, page: PAGE_URL ? `${PAGE_URL}#${PAGE_KEY}` : null });
  console.log(out);
}
