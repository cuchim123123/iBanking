import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignIn } from './sign-in';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('<SignIn /> component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('displays API error alerts on invalid credentials without invoking onLogin', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          error: {
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid username or password',
          },
        },
        401,
      ),
    );
    const onLogin = vi.fn();
    const user = userEvent.setup();

    render(<SignIn onLogin={onLogin} />);

    await user.type(screen.getByLabelText(/username/i), 'demo');
    await user.type(screen.getByLabelText(/password/i), 'wrong-pass');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid username or password');
    expect(onLogin).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('signs in, loads profile and wallet, and passes the authenticated session to onLogin', async () => {
    const profile = { fullName: 'Demo Payer', phone: '0000000000', email: 'payer@example.test' };
    const wallet = { postedBalanceVnd: '1000000', availableBalanceVnd: '1000000' };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/v1/auth/login') return jsonResponse({ accessToken: 'jwt-token-1' }, 200);
      if (url === '/api/v1/me') return jsonResponse(profile, 200);
      if (url === '/api/v1/wallet') return jsonResponse(wallet, 200);
      throw new Error('Unexpected URL: ' + url);
    });

    const onLogin = vi.fn();
    const user = userEvent.setup();

    render(<SignIn onLogin={onLogin} />);

    await user.type(screen.getByLabelText(/username/i), 'demo');
    await user.type(screen.getByLabelText(/password/i), 'local-tuition-demo');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(onLogin).toHaveBeenCalledWith({
        token: 'jwt-token-1',
        account: [profile, wallet],
      });
    });
  });

  it('toggles secret field visibility without disturbing form accessibility', async () => {
    const user = userEvent.setup();
    render(<SignIn onLogin={vi.fn()} />);

    const passwordInput = screen.getByLabelText(/password/i);
    expect(passwordInput).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('button', { name: 'Show secret characters' }));
    expect(passwordInput).toHaveAttribute('type', 'text');

    await user.click(screen.getByRole('button', { name: 'Hide secret characters' }));
    expect(passwordInput).toHaveAttribute('type', 'password');
  });
});
