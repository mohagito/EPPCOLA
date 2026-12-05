import { handleVerifyPinRequest } from '../_authCore.js';

export default async function handler(req, res) {
  return handleVerifyPinRequest(req, res);
}
