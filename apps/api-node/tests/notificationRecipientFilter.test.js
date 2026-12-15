import { notificationRecipientFilter } from '../src/domain/settings.js';

it.each(['nearbyEvents', 'chatMessages', 'eventReminders'])('selecciona la preferència %s dels destinataris', (category) => {
  expect(notificationRecipientFilter(category, ['u'])).toEqual({
    _id: { $in: ['u'] }, ['settings.' + category]: { $ne: false },
  });
});

it('rebutja una categoria que no és de notificacions', () => {
  expect(() => notificationRecipientFilter('language', ['u'])).toThrow(TypeError);
});
