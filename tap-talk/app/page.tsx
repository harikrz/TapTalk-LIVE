'use client';

import { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, type RemoteParticipant } from 'livekit-client';

type Person = { id: string; name: string; speaking: boolean };
type AudioDevice = { deviceId: string; label: string };

const makeCode = () => String(Math.floor(100000 + Math.random() * 900000));

function safeDeviceLabel(device: MediaDeviceInfo, index: number, kind: 'microphone' | 'speaker') {
  return device.label || `${kind === 'microphone' ? 'Microphone' : 'Speaker'} ${index + 1}`;
}

export default function Home() {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [embedMode, setEmbedMode] = useState(false);
  const [roomLocked, setRoomLocked] = useState(false);
  const [microphones, setMicrophones] = useState<AudioDevice[]>([]);
  const [speakers, setSpeakers] = useState<AudioDevice[]>([]);
  const [microphoneId, setMicrophoneId] = useState('');
  const [speakerId, setSpeakerId] = useState('');
  const [deviceMessage, setDeviceMessage] = useState('');

  const roomRef = useRef<Room | null>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const query = params.get('room');
    setEmbedMode(params.get('embed') === 'cloud9');
    if (query && /^\d{6}$/.test(query)) setCode(query);
    setRoomLocked(params.get('fixed') === '1' && !!query && /^\d{6}$/.test(query));

    const onDevicesChanged = () => {
      void refreshDevices(roomRef.current);
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevicesChanged);

    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevicesChanged);
      void roomRef.current?.disconnect();
      roomRef.current = null;
    };
  }, []);

  async function refreshDevices(targetRoom: Room | null) {
    try {
      const [inputDevices, outputDevices] = await Promise.all([
        Room.getLocalDevices('audioinput'),
        Room.getLocalDevices('audiooutput'),
      ]);
      setMicrophones(inputDevices.map((device, index) => ({
        deviceId: device.deviceId,
        label: safeDeviceLabel(device, index, 'microphone'),
      })));
      setSpeakers(outputDevices.map((device, index) => ({
        deviceId: device.deviceId,
        label: safeDeviceLabel(device, index, 'speaker'),
      })));
      if (targetRoom) {
        setMicrophoneId(current => current || '');
        setSpeakerId(current => current || '');
      }
    } catch {
      setDeviceMessage('Audio device list is unavailable. Check browser permissions.');
    }
  }

  function refreshPeople(room: Room) {
    const remote = Array.from(room.remoteParticipants.values()).map((participant: RemoteParticipant) => ({
      id: participant.identity,
      name: participant.name || 'Guest',
      speaking: participant.isSpeaking,
    }));
    setPeople([
      { id: room.localParticipant.identity, name: `${room.localParticipant.name || 'You'} (you)`, speaking: room.localParticipant.isSpeaking },
      ...remote,
    ]);
  }

  async function join(roomCode: string) {
    if (busy || connected) return;
    setError('');
    if (!/^\d{6}$/.test(roomCode)) { setError('Enter a valid 6-digit room code.'); return; }
    if (!name.trim()) { setError('Enter your name first.'); return; }

    setBusy(true);
    const room = new Room({ adaptiveStream: true, dynacast: true });

    try {
      const response = await fetch('/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: roomCode, name: name.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not join.');

      room.on(RoomEvent.ParticipantConnected, () => refreshPeople(room));
      room.on(RoomEvent.ParticipantDisconnected, () => refreshPeople(room));
      room.on(RoomEvent.ActiveSpeakersChanged, () => refreshPeople(room));
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === 'audio') {
          const element = track.attach();
          element.autoplay = true;
          audioRef.current?.appendChild(element);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach(element => element.remove()));
      room.on(RoomEvent.Disconnected, () => {
        setConnected(false);
        setMicOn(false);
        setPeople([]);
        setMicrophones([]);
        setSpeakers([]);
        roomRef.current = null;
      });

      await room.connect(data.url, data.token);
      roomRef.current = room;
      await room.localParticipant.setMicrophoneEnabled(false);
      try { await room.startAudio(); } catch { /* A user gesture may still be required by the browser. */ }

      setConnected(true);
      setCode(roomCode);
      window.history.replaceState({}, '', `${embedMode ? '/?room=' + roomCode + '&embed=cloud9' : '/?room=' + roomCode}${roomLocked ? '&fixed=1' : ''}`);
      refreshPeople(room);
      await refreshDevices(room);
    } catch (joinError) {
      await room.disconnect();
      setError(joinError instanceof Error ? joinError.message : 'Connection failed.');
    } finally {
      setBusy(false);
    }
  }

  async function toggleMic() {
    const room = roomRef.current;
    if (!room || busy) return;
    setBusy(true);
    setError('');
    try {
      await room.startAudio();
      const next = !micOn;
      if (next && microphoneId) await room.switchActiveDevice('audioinput', microphoneId);
      await room.localParticipant.setMicrophoneEnabled(next);
      setMicOn(next);
      if (next) await refreshDevices(room);
      refreshPeople(room);
    } catch (micError) {
      setError(micError instanceof Error ? micError.message : 'Microphone access failed. Check browser permissions.');
    } finally {
      setBusy(false);
    }
  }

  async function changeMicrophone(deviceId: string) {
    setMicrophoneId(deviceId);
    const room = roomRef.current;
    if (!room) return;
    if (!micOn) {
      setDeviceMessage('Microphone selected for the next time you turn it on.');
      return;
    }
    setBusy(true);
    setDeviceMessage('Switching microphone…');
    try {
      await room.switchActiveDevice('audioinput', deviceId);
      setDeviceMessage('Microphone selected.');
    } catch (deviceError) {
      setDeviceMessage(deviceError instanceof Error ? deviceError.message : 'Could not switch microphone.');
    } finally {
      setBusy(false);
    }
  }

  async function changeSpeaker(deviceId: string) {
    setSpeakerId(deviceId);
    const room = roomRef.current;
    if (!room) return;
    setBusy(true);
    setDeviceMessage('Switching speaker…');
    try {
      await room.startAudio();
      await room.switchActiveDevice('audiooutput', deviceId);
      setDeviceMessage('Speaker selected.');
    } catch (deviceError) {
      setDeviceMessage(deviceError instanceof Error ? deviceError.message : 'Speaker switching is not supported by this browser.');
    } finally {
      setBusy(false);
    }
  }

  async function leave() {
    const room = roomRef.current;
    roomRef.current = null;
    if (room) await room.disconnect();
    setConnected(false);
    setMicOn(false);
    setPeople([]);
    setMicrophones([]);
    setSpeakers([]);
    setMicrophoneId('');
    setSpeakerId('');
    setDeviceMessage('');
  }

  async function share() {
    const link = `${window.location.origin}/?room=${code}${roomLocked ? '&fixed=1' : ''}`;
    try {
      if (navigator.share) await navigator.share({ title: 'Join my TapTalk room', url: link });
      else { await navigator.clipboard.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 2500); }
    } catch (shareError) {
      if ((shareError as Error).name !== 'AbortError') setError('Could not share. Copy the address from your browser.');
    }
  }

  return (
    <main className={`shell${embedMode ? ' embed-shell' : ''}`}>
      <div className="brand"><span className="brandIcon">◉</span><span>TapTalk</span></div>
      <p className="eyebrow">YOUR PRIVATE VOICE ROOM</p>
      <h1>Talk with one tap.</h1>
      <p className="subtitle">Create a room, share a link, and talk instantly. No account needed.</p>

      <section className="panel">
        {!connected ? <>
          <label htmlFor="name">Your name</label>
          <input id="name" value={name} maxLength={32} onChange={event => setName(event.target.value)} placeholder="e.g. Hari" autoComplete="nickname" />
          <label htmlFor="room">6-digit room code</label>
          <div className="codeRow">
            <input id="room" value={code} inputMode="numeric" maxLength={6} disabled={roomLocked} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} placeholder="Enter room code" />
            {!roomLocked && <button className="secondary" onClick={() => setCode(makeCode())}>New code</button>}
          </div>
          <button className="primary" disabled={busy} onClick={() => void join(code)}>{busy ? 'Connecting…' : 'Join room'}</button>
          <p className="hint">To start a new room, tap “New code” and then “Join room”.</p>
        </> : <>
          <div className="roomHeader">
            <div><span className="liveDot" /> <strong>Connected</strong><div className="roomLabel">Room {code}</div></div>
            <button className="secondary" onClick={() => void share()}>{copied ? 'Copied!' : 'Share link'}</button>
          </div>

          <button aria-label={micOn ? 'Tap to mute microphone' : 'Tap to turn microphone on'} aria-pressed={micOn} className={`talk ${micOn ? 'talking' : ''}`} disabled={busy} onClick={() => void toggleMic()}>
            <span className="micIcon">{micOn ? '🎙' : '🎤'}</span>
            <strong>{micOn ? 'TAP TO MUTE' : 'TAP TO TALK'}</strong>
            <small>{micOn ? 'Your microphone is live' : 'Your microphone is off'}</small>
          </button>

          <div className="deviceControls">
            <div>
              <label htmlFor="microphoneSelect">Microphone</label>
              <select id="microphoneSelect" value={microphoneId} onChange={event => void changeMicrophone(event.target.value)} disabled={busy}>
                <option value="">System default microphone</option>
                {microphones.map((device, index) => <option key={`${device.deviceId}-${index}`} value={device.deviceId}>{device.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="speakerSelect">Speaker</label>
              <select id="speakerSelect" value={speakerId} onChange={event => void changeSpeaker(event.target.value)} disabled={busy}>
                <option value="">System default speaker</option>
                {speakers.map((device, index) => <option key={`${device.deviceId}-${index}`} value={device.deviceId}>{device.label}</option>)}
              </select>
            </div>
          </div>
          {deviceMessage && <p className="deviceMessage" aria-live="polite">{deviceMessage}</p>}
          <div className="participants">
            <h2>In this room · {people.length}</h2>
            {people.map(person => <div className="person" key={person.id}><span className={`avatar ${person.speaking ? 'speaking' : ''}`}>{person.name.charAt(0).toUpperCase()}</span><span>{person.name}</span>{person.speaking && <span className="speakingLabel">Speaking</span>}</div>)}
          </div>
          <button className="leave" onClick={() => void leave()}>Leave room</button>
        </>}
        {error && <p role="alert" className="error">{error}</p>}
      </section>
      <div ref={audioRef} className="hiddenAudio" aria-hidden="true" />
      <p className="footer">Works best while this page stays open. Use headphones to prevent echo.</p>
    </main>
  );
}
