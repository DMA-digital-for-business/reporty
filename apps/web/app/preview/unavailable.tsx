import { BrandLogo } from '@/components/brand-logo';

export function PreviewUnavailable() {
  return <main className="mx-auto w-full max-w-lg space-y-4 px-6 py-20">
    <BrandLogo />
    <h1 className="text-xl font-semibold">Anteprima non disponibile</h1>
    <p className="text-sm text-muted-foreground">Torna sul sito e scegli «Apri dashboard» nel pannello Reporty. Il pulsante compare dopo aver inserito il nome. Il solo indirizzo di questa pagina non dà accesso alle segnalazioni.</p>
  </main>;
}
