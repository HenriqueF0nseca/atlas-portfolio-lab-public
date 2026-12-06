import {afterEach, describe, expect, it, vi} from 'vitest';
import {notifyDevice, saveDeviceNotifications} from './deviceNotifications';

afterEach(() => vi.unstubAllGlobals());

describe('device notifications', () => {
  it('only shows an enabled category and keeps portfolio data out of the notification', async () => {
    const showNotification = vi.fn();
    const registration = {active: true, showNotification};
    vi.stubGlobal('localStorage', {getItem: () => 'price'});
    vi.stubGlobal('Notification', {permission: 'granted'});
    vi.stubGlobal('navigator', {serviceWorker: {register: vi.fn().mockResolvedValue(registration)}});
    await notifyDevice('import');
    expect(showNotification).not.toHaveBeenCalled();
    await notifyDevice('price');
    expect(showNotification).toHaveBeenCalledWith('Atlas', {
      body: 'Um limite de preço foi atingido.', tag: 'atlas-price', icon: '/atlas-192.png', data: 'price',
    });
  });

  it('keeps preferences untouched if the operating system denies permission', async () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', {setItem});
    vi.stubGlobal('Notification', {permission: 'default', requestPermission: vi.fn().mockResolvedValue('denied')});
    vi.stubGlobal('navigator', {serviceWorker: {}});
    await expect(saveDeviceNotifications(['price'])).resolves.toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });
});
