// Opened from the QR code (#CODE), from the Home Screen icon (#t=token), or by hand (type the code).
const form = document.querySelector('#form'), msg = document.querySelector('#msg'), code = document.querySelector('#code');

async function connect(body) {
  msg.textContent = 'Connecting…';
  try {
    const r = await fetch('/api/phone/pair', { method: 'POST', body: JSON.stringify(body) });
    if (r.ok) return location.replace('/');
    msg.textContent = (await r.json()).error;
  } catch {
    msg.textContent = 'Can’t reach your computer. Check that it is awake, that Coach is running, and that this phone is on the same Wi-Fi.';
  }
  form.hidden = false;
}

form.addEventListener('submit', e => { e.preventDefault(); connect({ code: code.value }); });

const hash = location.hash.slice(1);
if (hash.startsWith('t=')) connect({ token: hash.slice(2) });
else if (hash) {
  history.replaceState({}, '', '/pair'); // the code works once, so don't leave it in the address
  connect({ code: hash });
} else {
  msg.textContent = 'This device isn’t connected yet.';
  form.hidden = false;
}
