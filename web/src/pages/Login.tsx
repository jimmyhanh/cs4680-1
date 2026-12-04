import { useState, type FormEvent } from 'react';
import { ErrorNote } from '../components/ui';
import { api } from '../lib/api';
import { useAction } from '../lib/hooks';

export default function Login({ configured, onSignedIn }: { configured: boolean; onSignedIn: () => void }) {
  const [password, setPassword] = useState('');
  const { busy, error, run } = useAction();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await run(() => api.post('/api/auth/login', { password }));
    if (ok) onSignedIn();
  };
  return (
    <div className="login">
      <form onSubmit={(e) => void submit(e)}>
        <h1>AI Cinema Studio</h1>
        <p className="muted">Sign in as the Studio Owner to open the production office.</p>
        {!configured && (
          <div className="note warn">
            <strong>Sign-in is not set up on this server</strong>
            Run <code>npm run hash-password</code>, put the result in <code>STUDIO_OWNER_PASSWORD_HASH</code> in the server environment, then restart.
          </div>
        )}
        <label>
          Owner password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </label>
        <ErrorNote error={error} />
        <button className="primary" disabled={busy || !configured || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
