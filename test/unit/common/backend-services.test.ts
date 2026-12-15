import { readFileSync } from 'fs';

import { expect } from 'chai';
import { describe, it } from 'mocha';

import { services } from '../../../src/common/backend';
import { Rest } from '../../../src/editor-api/rest';

// config-base needs path aliases and a browser location, so read the local list from its source
const LIST = readFileSync('src/backend/config-base.ts', 'utf8').match(/UNSUPPORTED_SERVICES.*?= \[(.*?)\]/s)![1];
const UNSUPPORTED = [...LIST.matchAll(/'(\w+)'/g)].map((m) => m[1]);

describe('download and build delete services', () => {
    const all = services(new Rest());
    const local = Object.keys(all).filter((name) => !UNSUPPORTED.includes(name));

    it('hosted supplies static downloads and build deletion apart from publishing', () => {
        expect(all.staticDownloads).to.equal(true);
        expect(all.buildDeletion.projectBuildDelete).to.be.a('function');
        expect(all.publishing).to.not.have.property('projectBuildDelete');
    });

    it('local offers downloads and build deletion, not static downloads or publishing', () => {
        expect(local).to.include.members(['downloads', 'buildDeletion']);
        expect(local).to.not.include.members(['staticDownloads']);
        expect(local).to.not.include.members(['publishing']);
    });
});

describe('project management services', () => {
    const all = services(new Rest());

    it('hosted supplies unlocking and following apart from deleting', () => {
        expect(Object.keys(all.projectManagement)).to.deep.equal(['projectDelete']);
        expect(Object.keys(all.projectUnlock)).to.deep.equal(['projectUnlock']);
        expect(all.projectFollowing.watchCreate).to.be.a('function');
        expect(all.projectFollowing.starCreate).to.be.a('function');
    });
});
