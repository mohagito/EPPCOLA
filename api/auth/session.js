import { handleSessionRequest } from '../_authCore.js';

export default function handler(req, res) {
  return handleSessionRequest(req, res);
}
