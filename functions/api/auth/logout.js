import { sessionCookie } from '../../_lib/auth.js';
import { json } from '../../_lib/http.js';

export const onRequestPost = ({ request }) => json({ ok: true }, 200, { 'set-cookie': sessionCookie('', request, 0) });
