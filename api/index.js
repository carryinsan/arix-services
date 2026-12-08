import { handleApiRequest } from '../lib/router.js';

export const config = {
  api: {
    bodyParser: false,
    responseLimit: '8mb'
  }
};

export default async function handler(req, res) {
  return handleApiRequest(req, res);
}
