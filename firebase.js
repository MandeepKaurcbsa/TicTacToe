import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  runTransaction,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyC9BDb6WaYVdaULL5ycQSJxePoRouuN8n8',
  authDomain: 'tictactoe-online-mandeep.firebaseapp.com',
  projectId: 'tictactoe-online-mandeep',
  storageBucket: 'tictactoe-online-mandeep.firebasestorage.app',
  messagingSenderId: '355785602409',
  appId: '1:355785602409:web:b16da3ca0e92df26c639f8',
};

export const isFirebaseConfigured =
  Boolean(firebaseConfig.apiKey) &&
  Boolean(firebaseConfig.projectId) &&
  !firebaseConfig.apiKey.includes('YOUR_') &&
  !firebaseConfig.projectId.includes('YOUR_');

let db = null;
if (isFirebaseConfigured) {
  const app = initializeApp(firebaseConfig);
  db = getFirestore(app);
}

export { db, doc, getDoc, setDoc, updateDoc, onSnapshot, runTransaction };