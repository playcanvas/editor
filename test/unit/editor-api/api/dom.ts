import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { after, before } from 'mocha';
import sinon from 'sinon';

/**
 * Gives the enclosing suite a browser-like global scope, removed again once it ends.
 */
export const useDom = () => {
    before(() => {
        GlobalRegistrator.register({ url: 'http://localhost/' });

        // sinon decides at load, before any dom exists, that fake xhr is unsupported
        sinon.xhr.GlobalXMLHttpRequest = globalThis.XMLHttpRequest;
        sinon.xhr.supportsXHR = true;
    });
    after(async () => {
        sinon.xhr.supportsXHR = false;
        sinon.xhr.GlobalXMLHttpRequest = undefined;
        await GlobalRegistrator.unregister();
    });
};
