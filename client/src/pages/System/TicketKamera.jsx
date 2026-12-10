import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { deleteVorvertragPhotoApi, uploadVorvertragPhotoApi } from '../../services/vorvertrag.service';

function stopStream(stream) {
  stream?.getTracks?.().forEach((track) => track.stop());
}

function ticketPhotoSrc(src) {
  const value = String(src || '');
  const prefix = '/uploads/vorvertrag/';
  if (!value.startsWith(prefix)) return value;
  const name = value.slice(prefix.length).split('/').pop();
  if (!name || name.includes('..')) return value;
  return `/api/vorvertrag/files/${name}`;
}

function isPhotoFile(file) {
  const type = String(file?.type || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg' || type === 'image/png' || type === 'image/webp') return true;
  return /\.(jpe?g|png|webp)$/i.test(String(file?.name || ''));
}

export default function TicketKamera({
  ticketId,
  fotos = [],
  onFotosChange,
  draftPhotos = [],
  onDraftPhotosChange,
  compact = false
}) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState('');
  const saved = Array.isArray(fotos) ? fotos : [];
  const drafts = Array.isArray(draftPhotos) ? draftPhotos : [];
  const items = ticketId ? saved : drafts;

  const closeCamera = () => {
    stopStream(streamRef.current);
    streamRef.current = null;
    setOpen(false);
    setError('');
  };

  useEffect(() => () => stopStream(streamRef.current), []);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const start = async () => {
      setError('');
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Diese Kamera ist im Browser nicht verfügbar.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' } }
        });
        if (cancelled) {
          stopStream(stream);
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        if (!cancelled) setError('Kamera nicht erlaubt oder nicht gefunden.');
      }
    };
    start();
    return () => {
      cancelled = true;
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, [open]);

  const capture = async () => {
    const video = videoRef.current;
    if (!video || busy) return;
    if (!video.videoWidth) {
      setError('Kamera ist noch nicht bereit.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const maxWidth = 1600;
      const scale = Math.min(1, maxWidth / video.videoWidth);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
      if (!blob) throw new Error('Bild konnte nicht erstellt werden.');
      const file = new File([blob], `foto-${Date.now()}.jpg`, { type: 'image/jpeg' });
      if (!ticketId) {
        onDraftPhotosChange?.([
          ...drafts,
          {
            id: `draft-${Date.now()}`,
            src: URL.createObjectURL(file),
            name: file.name,
            file
          }
        ]);
        return;
      }
      const res = await uploadVorvertragPhotoApi(ticketId, file);
      onFotosChange?.(res?.fotos || res?.entry?.fotos || []);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Foto konnte nicht gespeichert werden.');
    } finally {
      setBusy(false);
    }
  };

  const addFiles = async (fileList) => {
    const files = Array.from(fileList || []).filter(isPhotoFile);
    if (!files.length) {
      setError('Nur JPG, PNG oder WebP.');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (!ticketId) {
        onDraftPhotosChange?.([
          ...drafts,
          ...files.map((file, index) => ({
            id: `draft-${Date.now()}-${index}-${file.name}`,
            src: URL.createObjectURL(file),
            name: file.name,
            file
          }))
        ]);
        return;
      }
      let next = saved;
      for (const file of files) {
        const res = await uploadVorvertragPhotoApi(ticketId, file);
        next = res?.fotos || res?.entry?.fotos || next;
      }
      onFotosChange?.(next);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Bild konnte nicht hochgeladen werden.');
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removePhoto = async (photo) => {
    if (!photo?.id || busy) return;
    if (!window.confirm('Dieses Foto löschen?')) return;
    if (!ticketId) {
      if (String(photo.src || '').startsWith('blob:')) URL.revokeObjectURL(photo.src);
      onDraftPhotosChange?.(drafts.filter((item) => item.id !== photo.id));
      if (preview === ticketPhotoSrc(photo.src)) setPreview('');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await deleteVorvertragPhotoApi(ticketId, photo.id);
      onFotosChange?.(res?.fotos || []);
      if (preview === ticketPhotoSrc(photo.src)) setPreview('');
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Foto konnte nicht gelöscht werden.');
    } finally {
      setBusy(false);
    }
  };

  const modal = open ? createPortal(
    <div className="ticket-kamera" role="dialog" aria-modal="true" aria-label="Kamera">
      <div className="ticket-kamera__panel">
        <div className="ticket-kamera__head">
          <h3>Kamera</h3>
          <button type="button" className="btn btn--secondary btn--small" onClick={closeCamera}>
            Schließen
          </button>
        </div>
        <video ref={videoRef} className="ticket-kamera__video" autoPlay playsInline muted />
        {error ? <p className="ticket-kamera__error">{error}</p> : null}
        <div className="ticket-kamera__actions">
          <button type="button" className="btn btn--primary" onClick={capture} disabled={busy}>
            {busy ? 'Speichern…' : 'Aufnehmen'}
          </button>
        </div>
        {items.length ? (
          <ul className="ticket-kamera__shots">
            {items.map((photo) => (
              <li key={photo.id}>
                <button type="button" onClick={() => setPreview(ticketPhotoSrc(photo.src))} title={photo.name}>
                  <img src={ticketPhotoSrc(photo.src)} alt={photo.name || 'Foto'} />
                </button>
                <button
                  type="button"
                  className="ticket-kamera__remove"
                  onClick={() => removePhoto(photo)}
                  disabled={busy}
                  aria-label="Foto löschen"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ticket-kamera__empty">Noch kein Foto an diesem Ticket.</p>
        )}
      </div>
    </div>,
    document.body
  ) : null;

  const previewModal = preview ? createPortal(
    <button type="button" className="offen-dokumente-lightbox" onClick={() => setPreview('')} aria-label="Bild schließen">
      <img src={preview} alt="" />
    </button>,
    document.body
  ) : null;

  return (
    <>
      {compact ? (
        <button
          type="button"
          className="vorvertrag-ticket-row__edit-icon"
          onClick={() => setOpen(true)}
          aria-label="Kamera öffnen"
          title={items.length ? `Kamera (${items.length})` : 'Kamera'}
        >
          <svg viewBox="0 0 24 24" aria-hidden>
            <path fill="currentColor" d="M9 4l1.5 2h5L17 4h3a2 2 0 012 2v12a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h5zm3 4.2A4.8 4.8 0 1016.8 13 4.8 4.8 0 0012 8.2zm0 2.1A2.7 2.7 0 1114.7 13 2.7 2.7 0 0112 10.3z" />
          </svg>
          {items.length ? <span className="ticket-kamera__count">{items.length}</span> : null}
        </button>
      ) : (
        <section className="ticket-kamera-block">
          <div className="ticket-kamera-block__head">
            <h3 className="vorvertrag-section-title">Fotos</h3>
            <div className="ticket-kamera-block__buttons">
              <button type="button" className="btn btn--outline btn--small" onClick={() => setOpen(true)} disabled={busy}>
                Kamera{items.length ? ` (${items.length})` : ''}
              </button>
              <label className="btn btn--outline btn--small offen-dokumente__upload">
                {busy ? 'Laden…' : 'Hochladen'}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  disabled={busy}
                  aria-label="Bilder hochladen"
                  onChange={(event) => addFiles(event.target.files)}
                />
              </label>
            </div>
          </div>
          {error && !open ? <p className="ticket-kamera__error">{error}</p> : null}
          {items.length ? (
            <ul className="ticket-kamera__shots ticket-kamera__shots--inline">
              {items.map((photo) => (
                <li key={photo.id}>
                  <button type="button" onClick={() => setPreview(ticketPhotoSrc(photo.src))} title={photo.name}>
                    <img src={ticketPhotoSrc(photo.src)} alt={photo.name || 'Foto'} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ticket-kamera__empty">Noch kein Foto an diesem Ticket.</p>
          )}
        </section>
      )}
      {modal}
      {previewModal}
    </>
  );
}
