export const notificationCategories = ['nearbyEvents', 'chatMessages'];
export const languages = ['ca', 'es', 'en'];

export function settingsOf(user) {
  return {
    language: user.settings?.language ?? 'ca',
    nearbyEvents: user.settings?.nearbyEvents ?? true,
    chatMessages: user.settings?.chatMessages ?? true,
  };
}
