// Optional screens from a folder named "private" next to web/. It is not part of this
// project (git ignores it); without it this is an empty object and nothing changes.
const found = Object.values(import.meta.glob('../../private/web.jsx', { eager: true }))[0];
export const addon = found ? found.default : {};
