import { useEffect, useState } from 'react';
import { getAccount } from './api/banking';
import { BankIcon, ShieldCheckIcon } from './components/icons';
import { SignIn, type Session } from './features/auth/sign-in';
import { Dashboard } from './pages/dashboard';

const CUSTOMER_STORAGE_KEY = 'ibanking_customer_token';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState('');
  const [isRestoring, setIsRestoring] = useState(() => {
    try {
      return Boolean(localStorage.getItem(CUSTOMER_STORAGE_KEY));
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      const savedToken = localStorage.getItem(CUSTOMER_STORAGE_KEY);
      if (savedToken) {
        getAccount(savedToken)
          .then((account) => {
            setSession({ token: savedToken, account });
          })
          .catch(() => {
            try {
              localStorage.removeItem(CUSTOMER_STORAGE_KEY);
            } catch {
              // ignore
            }
          })
          .finally(() => {
            setIsRestoring(false);
          });
        return;
      }
    } catch {
      // ignore
    }
    setIsRestoring(false);
  }, []);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__inner">
          <div className="app-brand">
            <span className="app-brand__mark">
              <BankIcon size={20} />
            </span>
            <div>
              <h1 className="app-brand__title">iBanking Tuition Payment</h1>
              <p className="app-brand__subtitle">
                Hold-First Wallet &amp; Authoritative University Settlement Portal
              </p>
            </div>
          </div>
          <div className="app-trust-chip">
            <ShieldCheckIcon size={15} />
            <span>Double-Entry VND Ledger · Single-Use OTP</span>
          </div>
        </div>
      </header>

      <main className="app-main">
        {isRestoring ? (
          <div
            className="auth-stage"
            style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}
          >
            <span className="spinner" aria-hidden="true" />
          </div>
        ) : session ? (
          <Dashboard
            session={session}
            onLogout={(reason) => {
              try {
                localStorage.removeItem(CUSTOMER_STORAGE_KEY);
              } catch {
                // ignore
              }
              setNotice(reason ?? '');
              setSession(null);
            }}
          />
        ) : (
          <div className="auth-stage">
            {notice && (
              <p role="alert" className="alert alert--warning">
                {notice}
              </p>
            )}
            <SignIn
              onLogin={(nextSession) => {
                setNotice('');
                setSession(nextSession);
              }}
            />
          </div>
        )}
      </main>

      <footer className="app-footer">
        <div className="app-footer__inner">
          <span>iBanking Tuition Settlement Service</span>
          <span>
            Exact VND Precision · Authoritative PostgreSQL State ·{' '}
            <a href="/admin.html" className="footer-link">
              Admin Console
            </a>
            {' · '}
            <a href="/durability.html" className="footer-link">
              Durability Testing
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
