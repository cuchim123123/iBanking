import { useState } from 'react';
import { SignIn, type Session } from './features/auth/sign-in';
import { Dashboard } from './pages/dashboard';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  return (
    <main>
      <h1>iBanking Tuition Payment</h1>
      {session ? <Dashboard session={session} onLogout={() => setSession(null)} /> : <SignIn onLogin={setSession} />}
    </main>
  );
}
