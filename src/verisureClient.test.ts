import { makeLogger } from './test/helpers';
import { VerisureClient } from './verisureClient';

const query = (operationName: string) => ({ operationName, query: 'query Something { x }' });
const mutation = { operationName: 'DoorLock', query: 'mutation DoorLock { x }' };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const serverError = () => reply({ errors: [{ message: 'Request Failed', data: { status: 503, errorCode: 'SYS_00004' } }] });
const unreachable = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

describe('VerisureClient', () => {
  let servers: string[];
  let respond: (server: string, operation: string) => Promise<Response> | Response;
  let client: VerisureClient;

  beforeEach(() => {
    servers = [];
    client = new VerisureClient(makeLogger(), 'a@b.c', undefined, ['vid=old']);
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const { host, pathname } = new URL(String(url));
      const server = host.slice(0, 12);
      servers.push(server);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return respond(server, body.operationName ?? pathname);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('switches server on a server error, and stays on the one that works', async () => {
    respond = (server) => (server === 'automation01' ? serverError() : reply({ data: { ok: true } }));
    await expect(client.client(query('a'))).resolves.toEqual({ ok: true });
    await client.client(query('b'));
    expect(servers).toEqual(['automation01', 'automation02', 'automation02']);
  });

  it.each(['ECONNREFUSED', 'ECONNRESET'])('switches server when one is unreachable (%s)', async (code) => {
    respond = (server) => {
      if (server === 'automation01') {
        throw unreachable(code);
      }
      return reply({ data: { ok: true } });
    };
    await expect(client.client(query('a'))).resolves.toEqual({ ok: true });
  });

  it('switches server when one never answers', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
    respond = (server) => {
      if (server === 'automation01') {
        throw new DOMException('timed out', 'TimeoutError');
      }
      return reply({ data: { ok: true } });
    };
    await expect(client.client(query('a'))).resolves.toEqual({ ok: true });
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15000);
  });

  it('lets parallel requests switch without disturbing each other', async () => {
    client.host = 'automation02.verisure.com';
    let hiccup = true;
    respond = (server, operation) => {
      if (server === 'automation01' || (operation === 'b' && hiccup)) {
        hiccup = false;
        return serverError();
      }
      return reply({ data: {} });
    };
    const poll = () => Promise.allSettled(['a', 'b', 'c', 'd', 'e'].map((name) => client.client(query(name))));
    const failures = (results: PromiseSettledResult<unknown>[]) => results.filter(({ status }) => status === 'rejected').length;

    expect(failures(await poll())).toBe(1);
    expect(failures(await poll())).toBe(0);
  });

  it('does not repeat a change that may have been carried out', async () => {
    respond = () => { throw unreachable('ECONNRESET'); };
    await expect(client.client(mutation)).rejects.toThrow('Could not reach automation01: ECONNRESET');
    expect(servers).toHaveLength(1);

    respond = () => { throw unreachable('ECONNREFUSED'); };
    await expect(client.client(mutation)).rejects.toThrow('ECONNREFUSED');
    expect(servers).toHaveLength(3);
  });

  it('does not switch server when denied or rate limited, and tells why', async () => {
    respond = () => reply({ errors: [{ message: 'Request Failed', data: { status: 403, errorCode: 'AUT_00055', errorMessage: 'No permission' } }] });
    await expect(client.client(query('a'))).rejects.toThrow('GraphQL response contains 1 errors: 403 AUT_00055 No permission');
    respond = () => reply({}, 429);
    await expect(client.client(query('a'))).rejects.toMatchObject({ isRateLimited: true });
    expect(servers).toHaveLength(2);
  });

  it('refreshes expired cookies once for parallel requests', async () => {
    let refreshes = 0;
    respond = (_, operation) => {
      if (operation === '/auth/token') {
        refreshes += 1;
        return new Response('{}', { headers: { 'set-cookie': 'vid=new; Path=/' } });
      }
      return client.cookies[0] === 'vid=new' ? reply({ data: { ok: true } }) : reply({}, 401);
    };
    await expect(Promise.all([client.client(query('a')), client.client(query('b'))])).resolves.toEqual([{ ok: true }, { ok: true }]);
    expect(refreshes).toBe(1);
  });

  it('gives up when the cookies cannot be refreshed', async () => {
    respond = () => reply({}, 401);
    await expect(client.client(query('a'))).rejects.toMatchObject({ response: { status: 401 } });
    expect(servers).toHaveLength(2);
  });
});
