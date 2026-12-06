'use client';

import {useEffect, useState} from 'react';
import {deviceNotificationLabels, deviceNotifications, saveDeviceNotifications, supportsDeviceNotifications,
  type DeviceNotification} from './deviceNotifications';

const categories = Object.entries(deviceNotificationLabels) as [DeviceNotification, string][];

export default function DeviceNotificationSettings() {
  const [available, setAvailable] = useState<boolean>();
  const [selected, setSelected] = useState<DeviceNotification[]>([]);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAvailable(supportsDeviceNotifications());
    setSelected(deviceNotifications());
  }, []);

  async function save() {
    setSaving(true);
    try {
      const saved = await saveDeviceNotifications(selected);
      setStatus(saved ? 'Preferências guardadas neste dispositivo.' : 'Ativa a permissão de notificações nas definições do navegador.');
    } catch {
      setStatus('Não foi possível guardar as preferências neste dispositivo.');
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel">
    <h2>Avisos neste dispositivo</h2>
    <p>Recebe avisos do navegador enquanto usas o Atlas. Os limites de preço usam a monitorização da Watchlist.</p>
    {available === false && <p>Este navegador disponibiliza os avisos apenas dentro do Atlas.</p>}
    {available && <fieldset disabled={saving}>
      <legend>Tipos de aviso</legend>
      {categories.map(([kind, label]) => <div key={kind}>
        <label><input type="checkbox" checked={selected.includes(kind)} onChange={event => {
          setStatus('');
          setSelected(event.target.checked ? [...selected, kind] : selected.filter(item => item !== kind));
        }}/>{' '}{label}</label>
      </div>)}
      <button type="button" onClick={save}>Guardar preferências do dispositivo</button>
    </fieldset>}
    {status && <p role="status">{status}</p>}
  </section>;
}
