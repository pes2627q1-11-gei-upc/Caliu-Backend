import { jest } from '@jest/globals';
import { accountWrite, exclusiveDeletion } from '../src/services/accountWrites.js';

it('espera una escriptura en curs i protegeix també el destinatari', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const writing = accountWrite(['a', 'b'], () => pending);
  const remove = jest.fn();
  const deleting = exclusiveDeletion('b', remove);
  expect(remove).not.toHaveBeenCalled();
  await expect(accountWrite(['b'], () => {})).rejects.toMatchObject({ status: 409 });
  finish();
  await Promise.all([writing, deleting]);
  expect(remove).toHaveBeenCalledTimes(1);
  await expect(accountWrite(['a', 'b'], () => {})).rejects.toMatchObject({ status: 409 });
});
it('permet reprendre un esborrat interromput', async () => {
  await expect(exclusiveDeletion('c', () => { throw Error('fallada'); })).rejects.toThrow();
  await expect(exclusiveDeletion('c', () => 204)).resolves.toBe(204);
});
