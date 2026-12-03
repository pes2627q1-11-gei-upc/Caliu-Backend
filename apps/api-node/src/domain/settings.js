export const notificationCategories = ['nearbyEvents', 'chatMessages'];

export function settingsOf(user) {
  return {
    nearbyEvents: user.settings?.nearbyEvents ?? true,
    chatMessages: user.settings?.chatMessages ?? true,
  };
}
