import { PROJECT_ID } from './config-base';
import { restRequest } from './worker-client';

/**
 * Keeps the page's project name in sync with the shared session.
 *
 * @param page - The page name shown in the tab title.
 */
export const installProjectSync = (page: string) => {
    document.addEventListener('DOMContentLoaded', () => {
        const update = (project: { name: string }) => {
            if (!('name' in window.config.project)) {
                return;
            }
            window.config.project.name = project.name;
            document.title = `${project.name} | ${page}`;
            if ('title' in window.config) {
                window.config.title = document.title;
            }
        };

        window.editor.on('messenger:project.name', ({ project }: { project: { name: string } }) => update(project));
        restRequest('GET', `/api/projects/${PROJECT_ID}`).then(({ status, body }) => {
            if (status === 200) {
                update(body as { name: string });
            }
        });
    });
};
