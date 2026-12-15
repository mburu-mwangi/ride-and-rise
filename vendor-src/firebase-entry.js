// The parts of the Firebase SDK that Ride & Rise uses, bundled into vendor/firebase.js (window.FB).
export { initializeApp } from 'firebase/app';
export {
  getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver,
  onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
  sendPasswordResetEmail, updateProfile, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, signInWithCredential
} from 'firebase/auth';
export {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, query, where, orderBy, limit,
  runTransaction, writeBatch, serverTimestamp, documentId
} from 'firebase/firestore';
