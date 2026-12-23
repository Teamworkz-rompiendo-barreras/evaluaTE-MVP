import { BreakableText } from '../components/BreakableText';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, FileUp } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { saveCV, skipCV } from '../features/personal/personalSlice';
import { usePageTitle } from '../hooks/usePageTitle';

// Menos que el tope del servidor (4 MB): el documento se guarda también
// en este dispositivo y uno mayor no cabría en el navegador.
const MAX_BYTES = 3 * 1024 * 1024;

/** Lee el fichero como data URL para guardarlo con el resto del estado. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('lectura'));
    };
    reader.onerror = () => reject(new Error('lectura'));
    reader.readAsDataURL(file);
  });
}

/** Un PDF de verdad empieza por «%PDF-», se llame como se llame. */
function hasPdfHeader(file: File): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) {
        resolve(false);
        return;
      }
      const bytes = new Uint8Array(reader.result);
      const header = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
      resolve(header === '%PDF-');
    };
    reader.onerror = () => resolve(false);
    reader.readAsArrayBuffer(file.slice(0, 5));
  });
}

/** Devuelve el motivo por el que el fichero no vale, o '' si vale. */
async function validateCv(file: File): Promise<string> {
  const looksLikePdf = file.type.toLowerCase().includes('pdf') || file.name.toLowerCase().endsWith('.pdf');
  if (!looksLikePdf || !(await hasPdfHeader(file))) {
    return 'Ese archivo no es un PDF. Elige tu CV guardado en PDF.';
  }
  if (file.size > MAX_BYTES) {
    return 'Ese archivo pesa más de 3 MB. Elige un PDF más ligero.';
  }
  return '';
}

export default function UploadCVPage() {
  usePageTitle('Tu currículum · EvalúaTE');
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const cvFile = useAppSelector((state) => state.personal.cvFile);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // El nombre del CV está guardado pero su contenido no (por ejemplo,
  // al entrar desde otro dispositivo): hay que adjuntarlo otra vez.
  const needsReattach = Boolean(cvFile?.fileName && !cvFile.fileContent);

  const rejectFile = (message: string) => {
    setFile(null);
    setError(message);
    if (inputRef.current) {
      inputRef.current.value = '';
      inputRef.current.focus();
    }
  };

  const handleChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    setError('');
    if (!selected) {
      setFile(null);
      return;
    }
    const problem = await validateCv(selected);
    if (problem) {
      rejectFile(problem);
      return;
    }
    setFile(selected);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working) return;
    if (!file) {
      setError('Elige primero tu currículum en PDF. Si no lo tienes a mano, pulsa «Seguir sin CV».');
      inputRef.current?.focus();
      return;
    }
    setWorking(true);
    setError('');
    try {
      const fileContent = await readAsDataUrl(file);
      dispatch(saveCV({ fileName: file.name, fileContent }));
      navigate('/resultados', { replace: true });
    } catch {
      setWorking(false);
      rejectFile('No hemos podido leer ese archivo. Prueba a elegirlo otra vez o usa otro PDF.');
    }
  };

  const handleSkip = () => {
    dispatch(skipCV());
    navigate('/resultados', { replace: true });
  };

  const describedBy = error ? 'cv-ayuda cv-error' : 'cv-ayuda';

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8">
      <div className="card">
        <h1 tabIndex={-1} className="mb-4 text-teamworkz-navy">
          Último paso: tu currículum
        </h1>
        <p className="mb-6 text-gray-800">
          Si tienes tu currículum (CV) en PDF, súbelo y lo analizamos. Si no lo tienes a mano, puedes seguir sin
          él y añadirlo más tarde.
        </p>

        {needsReattach && (
          <p className="alert alert-info mb-6">Vuelve a adjuntar tu currículum (CV) para preparar el informe.</p>
        )}

        <form onSubmit={(event) => void handleSubmit(event)} noValidate>
          <label htmlFor="cv-archivo" className="field-label">
            Elige tu currículum (PDF, máximo 3 MB)
          </label>
          <input
            ref={inputRef}
            id="cv-archivo"
            type="file"
            accept=".pdf,application/pdf"
            onChange={(event) => void handleChange(event)}
            disabled={working}
            aria-describedby={describedBy}
            aria-invalid={error ? 'true' : undefined}
            className="block w-full cursor-pointer rounded-xl border border-gray-300 bg-white p-3 text-base text-gray-900 file:mr-4 file:cursor-pointer file:rounded-lg file:border-0 file:bg-brand-100 file:px-4 file:py-3 file:font-bold file:text-brand-800"
          />
          <p id="cv-ayuda" className="field-help">
            Solo lo usamos para preparar tu informe. Puedes borrarlo cuando quieras.
          </p>
          {error && (
            <p id="cv-error" role="alert" className="field-error">
              {error}
            </p>
          )}
          {file && !error && (
            <p className="mt-2 break-words text-base text-gray-800">
              Archivo elegido: <strong><BreakableText value={file.name} /></strong>
            </p>
          )}

          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button type="submit" className="btn btn-primary" disabled={working} aria-busy={working}>
              <FileUp aria-hidden="true" size={20} />
              {working ? 'Preparando tu CV…' : 'Subir mi CV y ver mi informe'}
            </button>
            <button type="button" className="btn btn-secondary" onClick={handleSkip} disabled={working}>
              Seguir sin CV
            </button>
          </div>
        </form>

        <p className="mt-6">
          <Link to="/games" className="btn-link">
            <ArrowLeft aria-hidden="true" size={18} />
            Volver a mis actividades
          </Link>
        </p>
      </div>
    </div>
  );
}
