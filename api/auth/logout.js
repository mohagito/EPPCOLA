import { handleLogoutRequest } from '../_authCore.js';

export default function handler(req, res) {
  return handleLogoutRequest(req, res);
}
