import crypto from 'node:crypto';

// Jobs belong to the browser that made them. There are no accounts and no login:
// the first request from a browser gets a random id in an httpOnly cookie, and
// every job route only ever sees jobs carrying that id. Two people using the same
// link therefore cannot list or download each other's files.
export const VISITOR_COOKIE = 'skr_v';

const COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const VALID_ID = /^[a-f0-9]{32}$/;

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function visitorCookie(req, res, next) {
  let id = readCookie(req, VISITOR_COOKIE);
  if (!VALID_ID.test(String(id || ''))) {
    id = crypto.randomBytes(16).toString('hex');
    res.cookie(VISITOR_COOKIE, id, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: COOKIE_MAX_AGE_MS,
      secure: req.secure,
    });
  }
  req.visitorId = id;
  next();
}
