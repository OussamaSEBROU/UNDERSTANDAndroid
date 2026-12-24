import { Check, CircleDashed } from "lucide-react";

export function ProcessingSteps({ steps, active, detail }: { steps: string[]; active: number; detail?: string }) {
  return (
    <ul className="g-steps" role="status">
      {steps.slice(0, active + 1).map((step, index) => (
        <li key={step} className={index === active ? "is-active" : ""}>
          {index === active ? <CircleDashed className="size-4 animate-spin" aria-hidden="true" /> : <Check className="size-4" aria-hidden="true" />}
          <span>{step}{index === active && detail ? ` ${detail}` : ""}</span>
        </li>
      ))}
    </ul>
  );
}
