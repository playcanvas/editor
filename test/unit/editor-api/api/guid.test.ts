import { expect } from 'chai';
import { describe, it } from 'mocha';

import * as api from '../../../../src/editor-api/index';

import { useDom } from './dom';

describe('guid tests', function () {
    useDom();

    it('creates valid guid', function () {
        const guid = api.Guid.create();
        expect(guid).to.be.a('string');
        expect(guid.length).to.equal(36);
        expect(/^[a-z0-9]{8}-[a-z0-9]{4}-4[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{12}$/.test(guid)).to.equal(true);
    });

    it('creates different guids', function () {
        const guid1 = api.Guid.create();
        const guid2 = api.Guid.create();
        expect(guid1).to.not.equal(guid2);
    });
});
