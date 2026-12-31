import { MAI_OUTLINE } from '../../../../../app/renderer/src/components/mlin/cats/art/mai';
import { Icon } from './icons';

const destinations = [
  { id: 'projects', label: '项目' },
  { id: 'mlin', label: 'Mlin' },
  { id: 'profile', label: '更多' },
] as const;

export type Destination = typeof destinations[number]['id'];

export function MaiIcon({ size = 28 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 256 256" fill="none"
      stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round">
      <path d={MAI_OUTLINE} />
      <g fill="currentColor" stroke="none">
        <circle cx="96" cy="127" r="13" />
        <circle cx="169" cy="127" r="13" />
      </g>
      <path d="M115 149Q132 168 149 149" strokeWidth="13" />
    </svg>
  );
}

export function MainNavigation({ active, disabled, onNavigate }: {
  active: Destination;
  disabled: boolean;
  onNavigate: (destination: Destination) => void;
}) {
  return (
    <nav className="main-navigation" aria-label="主导航" data-active={active}>
      {destinations.map(({ id, label }) => (
        <button key={id} type="button" aria-label={label} aria-current={active === id ? 'page' : undefined}
          disabled={disabled} onClick={() => onNavigate(id)}>
          {id === 'mlin' ? <MaiIcon size={23} /> : <Icon name={id === 'projects' ? 'folder' : 'grid'} size={21} />}
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
