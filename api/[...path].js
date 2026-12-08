import handler from './index.js';

export const config = {
  api: {
    bodyParser: false,
    responseLimit: '8mb'
  }
};

export default handler;
