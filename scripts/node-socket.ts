// Lets the Worker's SMTP client (edge/smtp.ts) talk to a real server from Node, for tests and the
// pretend mail server. On a Worker the same job is done by cloudflare:sockets.
import { connect as tcp } from 'node:net';
import { Readable, Writable } from 'node:stream';
import type { Connect, SocketLike } from '../edge/smtp.ts';

export const nodeConnect: Connect = (host, port, mode) => {
  if (mode !== 'off') throw new Error('This test connection has no TLS.');
  const socket = tcp({ host, port });
  const like: SocketLike = {
    readable: Readable.toWeb(socket) as unknown as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(socket) as unknown as WritableStream<Uint8Array>,
    close: () => { socket.destroy(); },
  };
  return like;
};
