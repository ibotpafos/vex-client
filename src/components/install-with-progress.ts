import { DeviceEventEmitter } from 'react-native';
import { installManualUpdate } from '@/api/manualUpdateInstall';
import type { AppUpdateCheckResult } from '@/api/types';

function formatApkProgress(done: number, total: number) {
  if (!Number.isFinite(total) || !Number.isFinite(done) || total <= 0 || done < 0 || done > total) return null;
  if (done === total) return 'Проверяем обновление…';
  return `Подготовлено ${Math.floor(done * 100 / total)}% из ${(total / 1048576).toFixed(1).replace('.', ',')} МиБ`;
}

export async function installWithProgress(
  update: AppUpdateCheckResult,
  platform: 'android' | 'ios',
  setProgress: (text: string | null) => void,
) {
  if (platform !== 'android') return installManualUpdate(update, platform);
  setProgress('Готовим обновление…');
  const subscription = DeviceEventEmitter.addListener('VexApkProgress', ({ done, total }) => {
    setProgress(formatApkProgress(done, total));
  });
  try {
    return await installManualUpdate(update, platform);
  } finally {
    subscription.remove();
    setProgress(null);
  }
}
