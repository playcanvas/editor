/**
 * The path the build's files and local api are served under: `/`, or the `BASE_HREF` it was built with
 * (e.g. `/editor/_local/`). Pages keep their hosted urls either way. Always starts and ends with a slash.
 */
export const BASE_HREF = process.env.BASE_HREF || '/';

/**
 * The local backend's api path, under the base: the config's `url.api`, and the only path its service worker
 * answers, so it never touches a hosted page's requests.
 */
export const API_PATH = `${BASE_HREF}api/`;

/**
 * The service worker the launch page registers: hosted's url map, or under a base the local backend's api
 * relay, at its own path so the two never replace each other.
 */
export const SW_URL = `${BASE_HREF}editor/scene/js/url-map.sw.js`;

/**
 * The pages that service worker controls. Hosted launch has its own host, so the root; under a base, the
 * hosted editor's pages, which the local pages share, from `/editor` itself down.
 */
export const SW_SCOPE = BASE_HREF === '/' ? '/' : '/editor';
