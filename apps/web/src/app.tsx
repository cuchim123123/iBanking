import { useState } from 'react';
import { SignIn, type Session } from './features/auth/sign-in';
import { Dashboard } from './pages/dashboard';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState('');

  return (
    <main>
      <h1>iBanking Tuition Payment</h1>
      {session ? (
        <Dashboard
          session={session}
          onLogout={(reason) => {
            setNotice(reason ?? '');
            setSession(null);
          }}
        />
      ) : (
        <>
          {notice && <p role="alert">{notice}</p>}
          <SignIn
            onLogin={(nextSession) => {
              setNotice('');
              setSession(nextSession);
            }}
          />
        </>
      )}
    </main>
  );
}
