export const deviceNotificationLabels = {
  dividend: 'Dividendos registados',
  price: 'Limites de preço',
  import: 'Falhas de importação',
};
export type DeviceNotification = keyof typeof deviceNotificationLabels;

const storageKey = 'atlas-device-notifications';
const messages: Record<DeviceNotification, string> = {
  dividend: 'Há novos avisos de dividendos.',
  price: 'Um limite de preço foi atingido.',
  import: 'Uma importação precisa da tua atenção.',
};

export function supportsDeviceNotifications() {
  return typeof Notification !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}

export function deviceNotifications(): DeviceNotification[] {
  try {
    const saved = (localStorage.getItem(storageKey) ?? '').split(',');
    return (Object.keys(deviceNotificationLabels) as DeviceNotification[]).filter(key => saved.includes(key));
  } catch {
    return [];
  }
}

export async function saveDeviceNotifications(selected: DeviceNotification[]) {
  if (!supportsDeviceNotifications()) return false;
  if (selected.length && Notification.permission !== 'granted') {
    if (await Notification.requestPermission() !== 'granted') return false;
  }
  if (selected.length) await navigator.serviceWorker.register('/atlas-notifications.js');
  localStorage.setItem(storageKey, selected.join(','));
  return true;
}

export async function notifyDevice(kind: DeviceNotification) {
  if (!supportsDeviceNotifications() || Notification.permission !== 'granted' || !deviceNotifications().includes(kind)) return;
  try {
    const registration = await navigator.serviceWorker.register('/atlas-notifications.js');
    const active = registration.active ? registration : await navigator.serviceWorker.ready;
    await active.showNotification('Atlas', {body: messages[kind], tag: 'atlas-' + kind, icon: '/atlas-192.png', data: kind});
  } catch {
    // The corresponding notice remains available inside the Atlas interface.
  }
}
