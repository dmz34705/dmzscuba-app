import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { DEFAULT_PROFILE } from '../../lib/accountProfile';
import { SETTINGS_PENDING_STORAGE_KEY, shouldUploadPendingSettings, syncedSettingsKey } from '../../lib/appSettings';
import { prepareAccountData, releaseDeletedAccountData, startAccountDataSync, stopAccountDataSync } from '../../lib/accountDataSync';
import { sanitizeLayout } from '../layout/layoutPreferences';
import {
  addCustomerCertification,
  deleteOwnAccount,
  fetchAccount,
  linkExistingCustomerRecords,
  removeCustomerCertification,
  restoreSession,
  saveAccountSettings,
  saveCustomerProfile,
  signIn,
  signOut,
} from '../../lib/accountApi';

export function profileFromAccount(profile = {}, current = DEFAULT_PROFILE) {
  return {
    ...current,
    email: String(profile.email ?? current.email ?? ''),
    firstName: String(profile.firstName ?? current.firstName ?? ''),
    lastName: String(profile.lastName ?? current.lastName ?? ''),
    preferredName: String(profile.preferredName ?? current.preferredName ?? ''),
    phone: String(profile.phone ?? current.phone ?? ''),
    location: String(profile.location ?? current.location ?? ''),
    emergencyContactName: String(profile.emergencyContactName ?? current.emergencyContactName ?? ''),
    emergencyContactPhone: String(profile.emergencyContactPhone ?? current.emergencyContactPhone ?? ''),
  };
}

export default function useAccountSession({ appSettings, settingsLoaded, onRemoteSettings }) {
  const [account, setAccount] = useState(null);
  const [authStatus, setAuthStatus] = useState('restoring');
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [settingsSyncReady, setSettingsSyncReady] = useState(false);
  const [settingsSyncStatus, setSettingsSyncStatus] = useState('local');
  const [settingsRetry, setSettingsRetry] = useState(0);
  const appSettingsRef = useRef(appSettings);
  const onRemoteSettingsRef = useRef(onRemoteSettings);
  const preparedOwnerRef = useRef(null);
  const retryRestoreRef = useRef(false);
  // The signed-in diver, and the synced settings the account is known to hold.
  const ownerRef = useRef(null);
  const confirmedKeyRef = useRef(null);
  appSettingsRef.current = appSettings;
  onRemoteSettingsRef.current = onRemoteSettings;

  const resetSessionState = useCallback(() => {
    stopAccountDataSync();
    preparedOwnerRef.current = null;
    ownerRef.current = null;
    confirmedKeyRef.current = null;
    setAccount(null);
    setAuthStatus('signedOut');
    setSettingsSyncReady(false);
    setSettingsSyncStatus('local');
  }, []);

  const applyAccount = useCallback(async (accountData) => {
    if (preparedOwnerRef.current !== accountData?.profile?.userId) {
      await prepareAccountData(accountData?.profile?.userId);
      preparedOwnerRef.current = accountData?.profile?.userId;
    }
    setAccount(accountData);
    setProfile((current) => profileFromAccount(accountData?.profile, current));
    const userId = accountData?.profile?.userId || null;
    ownerRef.current = userId;
    const pending = await AsyncStorage.getItem(SETTINGS_PENDING_STORAGE_KEY).then((raw) => (raw ? JSON.parse(raw) : null)).catch(() => null);
    if (accountData?.appSettings && !shouldUploadPendingSettings(pending, userId)) {
      if (pending) await AsyncStorage.removeItem(SETTINGS_PENDING_STORAGE_KEY).catch(() => {});
      onRemoteSettingsRef.current(accountData.appSettings);
      confirmedKeyRef.current = syncedSettingsKey(accountData.appSettings);
    } else {
      // No account copy yet, or this phone holds a newer change the account never confirmed:
      // the phone's settings win. The save effect retries if this upload fails.
      await saveAccountSettings(appSettingsRef.current).catch(() => {});
    }
    setSettingsSyncReady(true);
    setSettingsSyncStatus('synced');
    setAuthStatus('signedIn');
    return accountData;
  }, []);

  useEffect(() => {
    if (authStatus !== 'signedIn') return undefined;
    return startAccountDataSync();
  }, [authStatus]);

  useEffect(() => {
    if (!settingsLoaded) return undefined;
    let active = true;
    restoreSession()
      .then((session) => (session ? fetchAccount() : null))
      .then(async (accountData) => {
        if (!active) return;
        if (!accountData) {
          setAuthStatus('signedOut');
          setSettingsSyncStatus('local');
          return;
        }
        await applyAccount(accountData);
      })
      .catch(() => {
        if (active) { retryRestoreRef.current = true; resetSessionState(); }
      });
    return () => { active = false; };
  }, [applyAccount, resetSessionState, settingsLoaded]);

  useEffect(() => {
    if (authStatus !== 'signedOut') return undefined;
    let active = true, busy = false;
    const timer = setInterval(async () => {
      if (!retryRestoreRef.current || busy) return;
      busy = true;
      try {
        const session = await restoreSession();
        const data = session ? await fetchAccount() : null;
        if (!active || !retryRestoreRef.current) return;
        if (data) await applyAccount(data);
        retryRestoreRef.current = false;
      } catch { /* A temporary network failure can recover without another sign-in. */ }
      finally { busy = false; }
    }, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [authStatus, applyAccount]);

  useEffect(() => {
    if (!settingsLoaded || authStatus !== 'signedIn' || !settingsSyncReady) return undefined;
    let active = true;
    const localKey = syncedSettingsKey(appSettings);
    // Mark the change unconfirmed straight away, before the save delay: if the app is closed
    // or the save fails, the next start uploads this instead of restoring the account's copy.
    if (localKey !== confirmedKeyRef.current && ownerRef.current) {
      AsyncStorage.setItem(SETTINGS_PENDING_STORAGE_KEY, JSON.stringify({ userId: ownerRef.current, at: new Date().toISOString() })).catch(() => {});
    }
    setSettingsSyncStatus('saving');
    const timeoutId = setTimeout(() => {
      saveAccountSettings(appSettings)
        .then(response => {
          if (!active) return;
          const remoteLayout = response?.appSettings?.layout;
          const confirmed = remoteLayout && JSON.stringify(sanitizeLayout(remoteLayout)) === JSON.stringify(sanitizeLayout(appSettings.layout));
          if (confirmed) {
            confirmedKeyRef.current = syncedSettingsKey(response.appSettings);
            if (confirmedKeyRef.current === localKey) AsyncStorage.removeItem(SETTINGS_PENDING_STORAGE_KEY).catch(() => {});
          }
          setSettingsSyncStatus(confirmed ? 'synced' : 'error');
        })
        .catch((error) => {
          if (!active) return;
          if (error?.code === 'AUTH_REQUIRED') {
            resetSessionState();
            return;
          }
          setSettingsSyncStatus('error');
        });
    }, 650);
    return () => { active = false; clearTimeout(timeoutId); };
  }, [appSettings, authStatus, resetSessionState, settingsLoaded, settingsSyncReady, settingsRetry]);

  useEffect(() => {
    if (settingsSyncStatus !== 'error' || authStatus !== 'signedIn') return undefined;
    const timer = setTimeout(() => setSettingsRetry(value => value + 1), 30000);
    return () => clearTimeout(timer);
  }, [settingsSyncStatus, authStatus]);

  const completeSignIn = useCallback(async (credentials) => {
    await signIn(credentials);
    try {
      return await applyAccount(await fetchAccount());
    } catch (error) {
      await signOut();
      resetSessionState();
      throw error;
    }
  }, [applyAccount, resetSessionState]);

  const completeSignOut = useCallback(async () => {
    retryRestoreRef.current = false;
    stopAccountDataSync();
    await signOut();
    resetSessionState();
  }, [resetSessionState]);

  const deleteAccount = useCallback(async (confirmation) => {
    const userId = account?.profile?.userId;
    if (!userId) throw new Error('Sign in again before deleting your account.');
    stopAccountDataSync(); // no upload may race the deletion
    try {
      await deleteOwnAccount({ confirmation, userId });
    } catch (error) {
      await prepareAccountData(userId).catch(() => {}); // resume normal sync
      throw error;
    }
    retryRestoreRef.current = false;
    await releaseDeletedAccountData(userId).catch(() => {});
    resetSessionState();
  }, [account, resetSessionState]);

  const completeAccountVerification = useCallback(async () => {
    await linkExistingCustomerRecords().catch(() => null);
    return applyAccount(await fetchAccount());
  }, [applyAccount]);

  const updateProfile = useCallback(async (nextProfile) => applyAccount(await saveCustomerProfile(nextProfile)), [applyAccount]);
  const addCertification = useCallback(async (certification) => applyAccount(await addCustomerCertification(certification)), [applyAccount]);
  const deleteCertification = useCallback(async (certificationId) => applyAccount(await removeCustomerCertification(certificationId)), [applyAccount]);

  return {
    account,
    addCertification,
    authStatus,
    completeAccountVerification,
    deleteAccount,
    deleteCertification,
    profile,
    settingsSyncStatus,
    signIn: completeSignIn,
    signOut: completeSignOut,
    updateProfile,
  };
}
