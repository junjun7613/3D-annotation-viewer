'use client';
import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuthState } from 'react-firebase-hooks/auth';
import { auth, provider } from '@/lib/firebase/firebase';
import { signInWithPopup, signOut } from 'firebase/auth';
import { FirebaseError } from 'firebase/app';

// ポップアップを閉じた・二重に開こうとして前の要求が取り消された、はユーザー操作なのでエラー扱いしない
const IGNORED_POPUP_ERRORS = ['auth/cancelled-popup-request', 'auth/popup-closed-by-user'];

export const SighIn = () => {
  const [user] = useAuthState(auth);
  const router = useRouter();
  const [isSignedIn, setIsSignedIn] = useState(false);

  useEffect(() => {
    if (user) {
      setIsSignedIn(true);
    } else {
      setIsSignedIn(false);
    }
  }, [user]);

  // ポップアップ表示中の再クリックで signInWithPopup を重ねて呼ばない
  const signingInRef = useRef(false);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const signInWithGoogle = async () => {
    if (signingInRef.current) return;
    signingInRef.current = true;
    setIsSigningIn(true);
    try {
      await signInWithPopup(auth, provider);
      setIsSignedIn(true);
      router.push('/');
    } catch (error) {
      if (error instanceof FirebaseError && IGNORED_POPUP_ERRORS.includes(error.code)) return;
      console.error('Sign in error:', error);
    } finally {
      signingInRef.current = false;
      setIsSigningIn(false);
    }
  };

  const signOutWithGoogle = async () => {
    try {
      await signOut(auth);
      setIsSignedIn(false);
    } catch (error) {
      console.error('Sign out error:', error);
    }
  };

  return (
    <>
      {isSignedIn ? (
        <button
          onClick={signOutWithGoogle}
          className="bg-blue-500 hover:bg-blue-700 text-white font-bold py-2 px-4 rounded shadow"
        >
          ログアウト
        </button>
      ) : (
        <button
          onClick={signInWithGoogle}
          disabled={isSigningIn}
          className="bg-blue-500 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-wait text-white font-bold py-2 px-4 rounded shadow"
        >
          ログインして利用
        </button>
      )}
    </>
  );
};

export default SighIn;
