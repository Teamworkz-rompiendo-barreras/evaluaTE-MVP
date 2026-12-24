import { bandForSkill, type EvidenceBand } from '../../utils/evidenceBands';

const LEVEL: Record<EvidenceBand, number> = {
  'Evidencia inicial': 1,
  'Evidencia funcional': 2,
  'Evidencia sólida': 3,
};
const C = 150;
const R = 112;

/**
 * Las competencias en un gráfico de radar de tres niveles, sin números
 * sobre 100. Cada eje lleva un número y la lista de debajo dice lo
 * mismo con palabras: el gráfico nunca es la única forma de saberlo.
 */
export default function SkillsRadar({ skills }: { skills: { name: string; score: number }[] }) {
  if (skills.length < 3) return null;
  const point = (index: number, radius: number): [number, number] => {
    const angle = (2 * Math.PI * index) / skills.length - Math.PI / 2;
    return [C + radius * Math.cos(angle), C + radius * Math.sin(angle)];
  };
  const polygon = (radius: (index: number) => number) =>
    skills.map((_, index) => point(index, radius(index)).map((v) => v.toFixed(1)).join(',')).join(' ');
  const bands = skills.map((skill) => bandForSkill(skill.score, skill.name));
  const reach = (index: number) => (LEVEL[bands[index] ?? 'Evidencia inicial'] / 3) * R;

  return (
    <figure className="m-0 mb-6 break-inside-avoid">
      <svg
        viewBox="0 0 300 300"
        role="img"
        aria-label={`Gráfico de radar de tus ${skills.length} competencias. La lista de debajo dice el nivel de cada una.`}
        className="mx-auto block w-full max-w-sm"
      >
        <g fill="none" stroke="currentColor" strokeWidth="1" className="text-gray-600">
          {[1, 2, 3].map((level) => (
            <polygon key={level} points={polygon(() => (level / 3) * R)} />
          ))}
          {skills.map((skill, index) => {
            const [x, y] = point(index, R);
            return <line key={skill.name} x1={C} y1={C} x2={x} y2={y} />;
          })}
        </g>
        <g className="text-brand-700">
          <polygon points={polygon(reach)} fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="3" />
          {skills.map((skill, index) => {
            const [x, y] = point(index, reach(index));
            return <circle key={skill.name} cx={x} cy={y} r="4.5" fill="currentColor" />;
          })}
        </g>
        <g fill="currentColor" fontSize="19" fontWeight="700" textAnchor="middle" className="text-gray-900">
          {skills.map((skill, index) => {
            const [x, y] = point(index, R + 22);
            return <text key={skill.name} x={x} y={y} dominantBaseline="central">{index + 1}</text>;
          })}
        </g>
      </svg>
      <figcaption className="mt-2 text-sm text-gray-700">
        El anillo pequeño es evidencia inicial, el mediano funcional y el grande sólida.
      </figcaption>
      <ol className="mt-3 grid list-decimal grid-cols-1 gap-1 pl-7 text-gray-800 sm:grid-cols-2">
        {skills.map((skill, index) => (
          <li key={skill.name}>
            {skill.name}: <strong>{bands[index]}</strong>
          </li>
        ))}
      </ol>
    </figure>
  );
}
