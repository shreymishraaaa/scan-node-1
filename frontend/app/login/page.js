'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, jsonBody } from '../../lib/api';
import { routeForRole, useAuth } from '../../components/Auth';

const initialStaffLogin = { email: '', password: '' };
const initialStaffSignup = { name: '', email: '', password: '' };
const initialAttendeeLogin = { email: '', password: '', code: '' };
const initialAttendeeSignup = { name: '', email: '', password: '', code: '' };

export default function LoginPage() {
  const router = useRouter();
  const { user, loading, refresh } = useAuth();
  // Sign in needs no account type: the account's own role decides where the user lands.
  const [signupAs, setSignupAs] = useState('attendee');
  const [flow, setFlow] = useState('login');
  const [staffLogin, setStaffLogin] = useState(initialStaffLogin);
  const [staffSignup, setStaffSignup] = useState(initialStaffSignup);
  const [attendeeLogin, setAttendeeLogin] = useState(initialAttendeeLogin);
  const [attendeeSignup, setAttendeeSignup] = useState(initialAttendeeSignup);
  const [attendeeLoginMethod, setAttendeeLoginMethod] = useState('password');
  const [attendeeOtpSent, setAttendeeOtpSent] = useState(false);
  const [signupOtpSent, setSignupOtpSent] = useState(false);
  const [message, setMessage] = useState('');
  const [developmentCode, setDevelopmentCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && user) router.replace(routeForRole(user.role));
  }, [loading, user, router]);

  function clearStatus() {
    setError('');
    setMessage('');
    setDevelopmentCode('');
  }

  async function finishLogin(path, body) {
    const data = await api(path, { method: 'POST', body: jsonBody(body) });
    await refresh();
    router.replace(routeForRole(data.user.role));
  }

  async function staffSignIn(event) {
    event.preventDefault();
    clearStatus();
    // Browsers accept "name@123" as an email; the server needs a full address such as name@gmail.com.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(staffLogin.email.trim())) {
      setError('Enter your full email address, for example name@gmail.com.');
      return;
    }
    setBusy(true);
    try {
      await finishLogin('/auth/login', staffLogin);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  async function requestAttendeeOtp(event) {
    event.preventDefault();
    setBusy(true);
    clearStatus();
    try {
      const data = await api('/attendee-auth/request-otp', {
        method: 'POST',
        body: jsonBody({ email: attendeeLogin.email }),
      });
      setDevelopmentCode(data.developmentCode || '');
      setMessage(data.developmentCode
        ? data.message
        : `${data.message} If this email has an event pass, check the backend terminal for the code in local development.`);
      setAttendeeLogin((current) => ({ ...current, code: '' }));
      setAttendeeOtpSent(true);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyAttendeeOtp(event) {
    event.preventDefault();
    setBusy(true);
    clearStatus();
    try {
      await finishLogin('/attendee-auth/verify-otp', {
        email: attendeeLogin.email,
        code: attendeeLogin.code,
      });
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  async function requestAttendeeSignup(event) {
    event.preventDefault();
    setBusy(true);
    clearStatus();
    try {
      const data = await api('/attendee-auth/signup', {
        method: 'POST',
        body: jsonBody({
          name: attendeeSignup.name,
          email: attendeeSignup.email,
          password: attendeeSignup.password,
        }),
      });
      setDevelopmentCode(data.developmentCode || '');
      setMessage(data.developmentCode
        ? 'Enter the verification code shown below to finish signup.'
        : `${data.message} In local development, check the backend terminal for the code.`);
      setSignupOtpSent(true);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyAttendeeSignup(event) {
    event.preventDefault();
    setBusy(true);
    clearStatus();
    try {
      await finishLogin('/attendee-auth/signup/verify', {
        email: attendeeSignup.email,
        code: attendeeSignup.code,
      });
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  async function staffSignUp(event) {
    event.preventDefault();
    setBusy(true);
    clearStatus();
    const body = { ...staffSignup, role: 'volunteer' };
    try {
      await finishLogin('/auth/signup', body);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center bg-gradient-to-br from-mist to-slate-100 p-4">
      <section className="w-full max-w-md rounded-3xl bg-white p-7 shadow-xl shadow-slate-300/40">
        <p className="text-center text-3xl font-bold text-brand">ScanNode</p>
        <p className="mt-1 text-center text-slate-500">Event passes and check-in</p>

        <div className="mt-7 grid grid-cols-2 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            className={`rounded-lg py-2 text-sm font-semibold ${flow === 'login' ? 'bg-white text-brand shadow-sm' : 'text-slate-500'}`}
            onClick={() => { setFlow('login'); setAttendeeLoginMethod('password'); setAttendeeOtpSent(false); setSignupOtpSent(false); clearStatus(); }}
          >
            Sign in
          </button>
          <button
            type="button"
            className={`rounded-lg py-2 text-sm font-semibold ${flow === 'signup' ? 'bg-white text-brand shadow-sm' : 'text-slate-500'}`}
            onClick={() => { setFlow('signup'); setAttendeeOtpSent(false); setSignupOtpSent(false); clearStatus(); }}
          >
            Sign up
          </button>
        </div>

        {error && <p className="mt-4 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
        {message && <p className="mt-4 rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
        {developmentCode && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-center">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800">Development verification code</p>
            <p className="mt-1 font-mono text-3xl font-bold tracking-[.35em] text-emerald-950">{developmentCode}</p>
          </div>
        )}

        {flow === 'login' && attendeeLoginMethod === 'password' && (
          <form onSubmit={staffSignIn} className="mt-5 space-y-4">
            <div>
              <label className="label" htmlFor="login-email">Email</label>
              <input id="login-email" className="input" type="email" autoComplete="username" required value={staffLogin.email} onChange={(event) => setStaffLogin({ ...staffLogin, email: event.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="login-password">Password</label>
              <input id="login-password" className="input" type="password" autoComplete="current-password" required value={staffLogin.password} onChange={(event) => setStaffLogin({ ...staffLogin, password: event.target.value })} />
            </div>
            <button disabled={busy} className="button w-full">{busy ? 'Signing in…' : 'Sign in'}</button>
            <p className="text-center text-sm text-slate-500">
              Have an event pass but no password?{' '}
              <button type="button" className="font-semibold text-brand underline" onClick={() => { setAttendeeLoginMethod('otp'); setAttendeeOtpSent(false); clearStatus(); }}>
                Sign in with an email code
              </button>
            </p>
          </form>
        )}

        {flow === 'login' && attendeeLoginMethod === 'otp' && (
          <div className="mt-5">
            {!attendeeOtpSent ? (
              <form onSubmit={requestAttendeeOtp} className="space-y-4">
                <div>
                  <label className="label" htmlFor="attendee-otp-email">Pass email</label>
                  <input id="attendee-otp-email" className="input" type="email" autoComplete="email" required value={attendeeLogin.email} onChange={(event) => setAttendeeLogin({ ...attendeeLogin, email: event.target.value })} />
                </div>
                <button disabled={busy} className="button w-full">{busy ? 'Sending…' : 'Send verification code'}</button>
              </form>
            ) : (
              <form onSubmit={verifyAttendeeOtp} className="space-y-4">
                <p className="text-sm text-slate-600">
                  Enter the latest code sent to <strong>{attendeeLogin.email}</strong>. Codes expire after 10 minutes; requesting a new code replaces the previous one.
                </p>
                <div>
                  <label className="label" htmlFor="attendee-otp-code">6-digit code</label>
                  <input id="attendee-otp-code" className="input text-center text-2xl tracking-[.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength="6" required value={attendeeLogin.code} onChange={(event) => setAttendeeLogin({ ...attendeeLogin, code: event.target.value.replace(/\D/g, '') })} />
                </div>
                <button disabled={busy} className="button w-full">{busy ? 'Verifying…' : 'View my pass'}</button>
                <button type="button" className="button-secondary w-full" disabled={busy} onClick={requestAttendeeOtp}>
                  {busy ? 'Sending…' : 'Send a new code'}
                </button>
                <button type="button" className="button-secondary w-full" onClick={() => { setAttendeeOtpSent(false); clearStatus(); }}>Use another email</button>
              </form>
            )}
            <button type="button" className="mt-4 w-full text-center text-sm font-semibold text-brand underline" onClick={() => { setAttendeeLoginMethod('password'); setAttendeeOtpSent(false); clearStatus(); }}>
              Sign in with email and password
            </button>
          </div>
        )}

        {flow === 'signup' && (
          <div className="mt-5 space-y-4">
            <div className="flex items-center justify-center gap-2 text-sm">
              <span className="text-slate-500">I am</span>
              {[['attendee', 'an attendee'], ['volunteer', 'a volunteer']].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`rounded-full border px-3 py-1 font-semibold ${signupAs === value ? 'border-brand bg-brand text-white' : 'border-slate-200 text-slate-600'}`}
                  onClick={() => { setSignupAs(value); setSignupOtpSent(false); clearStatus(); }}
                >
                  {label}
                </button>
              ))}
            </div>

            {signupAs === 'volunteer' ? (
              <form onSubmit={staffSignUp} className="space-y-4">
                <div>
                  <label className="label" htmlFor="staff-name">Name</label>
                  <input id="staff-name" className="input" autoComplete="name" required maxLength="150" value={staffSignup.name} onChange={(event) => setStaffSignup({ ...staffSignup, name: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="staff-signup-email">Email</label>
                  <input id="staff-signup-email" className="input" type="email" autoComplete="email" required maxLength="255" value={staffSignup.email} onChange={(event) => setStaffSignup({ ...staffSignup, email: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="staff-signup-password">Password (at least 12 characters)</label>
                  <input id="staff-signup-password" className="input" type="password" autoComplete="new-password" required minLength="12" maxLength="200" value={staffSignup.password} onChange={(event) => setStaffSignup({ ...staffSignup, password: event.target.value })} />
                </div>
                <button disabled={busy} className="button w-full">{busy ? 'Creating account…' : 'Create volunteer account'}</button>
              </form>
            ) : !signupOtpSent ? (
              <form onSubmit={requestAttendeeSignup} className="space-y-4">
                <div>
                  <label className="label" htmlFor="attendee-name">Name</label>
                  <input id="attendee-name" className="input" autoComplete="name" required maxLength="150" value={attendeeSignup.name} onChange={(event) => setAttendeeSignup({ ...attendeeSignup, name: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="attendee-signup-email">Email</label>
                  <input id="attendee-signup-email" className="input" type="email" autoComplete="email" required maxLength="255" value={attendeeSignup.email} onChange={(event) => setAttendeeSignup({ ...attendeeSignup, email: event.target.value })} />
                </div>
                <div>
                  <label className="label" htmlFor="attendee-signup-password">Password (at least 12 characters)</label>
                  <input id="attendee-signup-password" className="input" type="password" autoComplete="new-password" required minLength="12" maxLength="200" value={attendeeSignup.password} onChange={(event) => setAttendeeSignup({ ...attendeeSignup, password: event.target.value })} />
                </div>
                <button disabled={busy} className="button w-full">{busy ? 'Sending code…' : 'Verify email and sign up'}</button>
              </form>
            ) : (
              <form onSubmit={verifyAttendeeSignup} className="space-y-4">
                <div>
                  <label className="label" htmlFor="attendee-signup-code">6-digit verification code</label>
                  <input id="attendee-signup-code" className="input text-center text-2xl tracking-[.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength="6" required value={attendeeSignup.code} onChange={(event) => setAttendeeSignup({ ...attendeeSignup, code: event.target.value.replace(/\D/g, '') })} />
                </div>
                <button disabled={busy} className="button w-full">{busy ? 'Verifying…' : 'Finish signup'}</button>
                <button type="button" className="button-secondary w-full" onClick={() => { setSignupOtpSent(false); clearStatus(); }}>Use another email</button>
              </form>
            )}
            <p className="text-center text-xs text-slate-500">Admin accounts are created by a Super Admin.</p>
          </div>
        )}
      </section>
    </main>
  );
}
