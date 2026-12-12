import api from '@/lib/axios';

// Descarga un archivo del servidor usando el nombre que él mismo propone (Content-Disposition).
// Si falla, el error llega como Blob: se lee para mostrar el mensaje del servidor.
export async function downloadFile(path: string, params: Record<string, string> = {}, fallbackName = 'ATTENDVO.xlsx') {
  try {
    const r = await api.get(path, { params, responseType: 'blob' });
    const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || fallbackName;
    const url = URL.createObjectURL(r.data as Blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    // Safari y algunos Android cancelan la descarga si el enlace se libera en el mismo instante
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return name;
  } catch (e) {
    const data = (e as { response?: { data?: unknown } })?.response?.data;
    if (data instanceof Blob) { try { throw new Error(JSON.parse(await data.text()).error || 'No se pudo generar el archivo.'); } catch (inner) { if (inner instanceof Error && inner.message) throw inner; } }
    throw new Error('No se pudo generar el archivo. Intenta de nuevo.');
  }
}
