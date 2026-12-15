import { providerIconSurface } from "../../lib/provider-brands";

export function ProviderLogo({ icon, className }: { icon: string; className?: string }) {
  return <img alt="" draggable={false} src={icon} className={className} data-brand-surface={providerIconSurface(icon)} />;
}

export function ProviderMark({ icon }: { icon: string }) {
  return <span className="provider-mark" aria-hidden="true"><ProviderLogo icon={icon} /></span>;
}
