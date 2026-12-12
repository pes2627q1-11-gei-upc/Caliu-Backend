// eventReminders (#271): recordatori push abans dels esdeveniments marcats amb «Hi aniré».
export const notificationCategories = ['nearbyEvents', 'chatMessages', 'eventReminders'];
export const languages = ['ca', 'es', 'en'];

export function settingsOf(user) {
  return {
    language: user.settings?.language ?? 'ca',
    nearbyEvents: user.settings?.nearbyEvents ?? true,
    chatMessages: user.settings?.chatMessages ?? true,
    eventReminders: user.settings?.eventReminders ?? true,
  };
}

export function notificationRecipientFilter(category, userIds) {
  if (!notificationCategories.includes(category)) throw new TypeError('Categoria desconeguda');
  return { _id: { $in: userIds }, ['settings.' + category]: { $ne: false } };
}
