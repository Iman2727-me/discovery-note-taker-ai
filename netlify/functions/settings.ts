import { handleSettings } from '../../server/settings';

// A hosted copy is set up with environment variables, so this only reports what is connected.
export default (req: Request) => handleSettings(req, false);

export const config = { path: '/api/settings' };
