import { selectBackend } from '@/common/backend';

import { online } from './online';

// the hosted pages' backend: the template has already injected `config`
selectBackend(online);
