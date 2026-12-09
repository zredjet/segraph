// デザインシステム Aizome の部品（Button, TextField, Select, RadioGroup, Switch, Badge, Alert, Icon）。

import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

function cx(...names: (string | false | null | undefined)[]): string {
  return names.filter(Boolean).join(" ");
}

type Shape = ["path", { d: string }] | ["circle", { cx: number; cy: number; r: number; fill?: string; stroke?: string }];

const ICONS = {
  check: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  x: [["path", { d: "M6 6l12 12M18 6L6 18" }]],
  "chevron-down": [["path", { d: "M6 9l6 6 6-6" }]],
  "chevron-right": [["path", { d: "M9 6l6 6-6 6" }]],
  search: [
    ["circle", { cx: 11, cy: 11, r: 6.5 }],
    ["path", { d: "M16 16l4 4" }],
  ],
  info: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 11v5.5M12 7.6v.01" }],
  ],
  "check-circle": [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M8.5 12.3l2.4 2.4 4.6-5" }],
  ],
  "alert-triangle": [
    ["path", { d: "M12 4.2L3 19.5h18z" }],
    ["path", { d: "M12 10v4.2M12 16.9v.01" }],
  ],
  "alert-circle": [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 7.5v5.2M12 16.2v.01" }],
  ],
  undo: [
    ["path", { d: "M9 14 4 9l5-5" }],
    ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 0 11H11" }],
  ],
  redo: [
    ["path", { d: "M15 14l5-5-5-5" }],
    ["path", { d: "M20 9H9.5a5.5 5.5 0 0 0 0 11H13" }],
  ],
  play: [["path", { d: "M7 4.5v15l12-7.5z" }]],
  stop: [["path", { d: "M6 6h12v12H6z" }]],
  repeat: [
    ["path", { d: "M17 2l4 4-4 4" }],
    ["path", { d: "M3 11V9a4 4 0 0 1 4-4h14" }],
    ["path", { d: "M7 22l-4-4 4-4" }],
    ["path", { d: "M21 13v2a4 4 0 0 1-4 4H3" }],
  ],
  volume: [
    ["path", { d: "M11 5L6 9H2v6h4l5 4V5z" }],
    ["path", { d: "M15.5 8.5a5 5 0 0 1 0 7" }],
    ["path", { d: "M18.5 5.5a9 9 0 0 1 0 13" }],
  ],
  headphones: [
    ["path", { d: "M4 15v-3a8 8 0 0 1 16 0v3" }],
    ["path", { d: "M4 15a2 2 0 0 0 2 2h1v-5H6a2 2 0 0 0-2 2zM20 15a2 2 0 0 1-2 2h-1v-5h1a2 2 0 0 1 2 2z" }],
  ],
  zap: [["path", { d: "M13 2L4 14h7l-1 8 9-12h-7l1-8z" }]],
  download: [
    ["path", { d: "M12 3v12M7 10l5 5 5-5" }],
    ["path", { d: "M4 19h16" }],
  ],
  layers: [
    ["path", { d: "M12 3L2 8.5 12 14l10-5.5L12 3z" }],
    ["path", { d: "M2 13.5L12 19l10-5.5" }],
  ],
  shuffle: [
    ["path", { d: "M16 3h5v5M4 20L21 3" }],
    ["path", { d: "M21 16v5h-5M15 15l6 6M4 4l5 5" }],
  ],
  trash: [
    ["path", { d: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" }],
  ],
  copy: [
    ["path", { d: "M9 9h11v11H9z" }],
    ["path", { d: "M5 15H4V4h11v1" }],
  ],
  sun: [
    ["circle", { cx: 12, cy: 12, r: 4 }],
    ["path", { d: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" }],
  ],
  moon: [["path", { d: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" }]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 20, label, className }: { name: IconName; size?: number; label?: string; className?: string }): ReactNode {
  const shapes: Shape[] = ICONS[name];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("az-icon", className)}
      focusable="false"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {shapes.map(([tag, props], index) =>
        tag === "path" ? <path key={index} {...props} /> : <circle key={index} {...props} />,
      )}
    </svg>
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  iconStart?: IconName;
  iconEnd?: IconName;
}

export function Button({
  variant = "secondary",
  size = "md",
  iconStart,
  iconEnd,
  className,
  children,
  type,
  ...rest
}: ButtonProps): ReactNode {
  const iconSize = size === "sm" ? 15 : 18;
  const hasLabel = children !== undefined && children !== null && children !== false;
  return (
    <button
      type={type ?? "button"}
      {...rest}
      className={cx("az-btn", `az-btn--${variant}`, `az-btn--${size}`, !hasLabel && "az-btn--icon", className)}
    >
      {iconStart && <Icon name={iconStart} size={iconSize} />}
      {hasLabel && <span className="az-btn__label">{children}</span>}
      {iconEnd && <Icon name={iconEnd} size={iconSize} />}
    </button>
  );
}

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
  size?: "sm" | "md";
  icon?: IconName;
  suffix?: ReactNode;
  fieldClassName?: string;
}

export function TextField({
  label,
  description,
  error,
  size = "md",
  icon,
  suffix,
  fieldClassName,
  id,
  disabled,
  ...rest
}: TextFieldProps): ReactNode {
  const autoId = useId();
  const controlId = id ?? autoId;
  const describedBy = error ? `${controlId}-err` : description ? `${controlId}-desc` : undefined;
  return (
    <div className={cx("az-field", fieldClassName)}>
      {label && (
        <label className="az-field__label" htmlFor={controlId}>
          {label}
        </label>
      )}
      <div className={cx("az-input", `az-input--${size}`, error ? "az-input--invalid" : false, disabled && "az-input--disabled")}>
        {icon && (
          <span className="az-input__affix">
            <Icon name={icon} size={16} />
          </span>
        )}
        <input
          {...rest}
          id={controlId}
          disabled={disabled}
          className="az-input__control"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        {suffix && <span className="az-input__affix">{suffix}</span>}
      </div>
      {description && !error && (
        <p id={`${controlId}-desc`} className="az-field__desc">
          {description}
        </p>
      )}
      {error && (
        <p id={`${controlId}-err`} className="az-field__error">
          <Icon name="alert-circle" size={14} />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  label?: ReactNode;
  options: readonly { value: string; label: string }[] | readonly string[];
  size?: "sm" | "md";
  fieldClassName?: string;
}

export function Select({ label, options, size = "md", fieldClassName, id, disabled, ...rest }: SelectProps): ReactNode {
  const autoId = useId();
  const controlId = id ?? autoId;
  return (
    <div className={cx("az-field", fieldClassName)}>
      {label && (
        <label className="az-field__label" htmlFor={controlId}>
          {label}
        </label>
      )}
      <div className={cx("az-input", "az-select", `az-input--${size}`, disabled && "az-input--disabled")}>
        <select {...rest} id={controlId} disabled={disabled} className="az-input__control">
          {options.map((option) => {
            const val = typeof option === "string" ? option : option.value;
            const text = typeof option === "string" ? option : option.label;
            return (
              <option key={val} value={val}>
                {text}
              </option>
            );
          })}
        </select>
        <Icon name="chevron-down" size={15} className="az-select__chevron" />
      </div>
    </div>
  );
}

export function Switch({
  label,
  description,
  checked,
  onChange,
  disabled,
  "aria-label": ariaLabel,
}: {
  label?: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  "aria-label"?: string;
}): ReactNode {
  const id = useId();
  return (
    <div className={cx("az-switch", disabled && "is-disabled")}>
      <button
        type="button"
        role="switch"
        id={id}
        aria-checked={checked}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={description ? `${id}-desc` : undefined}
        disabled={disabled}
        className="az-switch__track"
        onClick={() => onChange(!checked)}
      >
        <span className="az-switch__thumb" />
      </button>
      {(label || description) && (
        <span className="az-check__text">
          {label && (
            <label htmlFor={id} className="az-check__label">
              {label}
            </label>
          )}
          {description && (
            <span id={`${id}-desc`} className="az-check__desc">
              {description}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export function Badge({
  tone = "neutral",
  dot,
  className,
  children,
}: {
  tone?: "neutral" | "primary" | "danger";
  dot?: boolean;
  className?: string;
  children: ReactNode;
}): ReactNode {
  return (
    <span className={cx("az-badge", `az-badge--${tone}`, className)}>
      {dot && <span className="az-badge__dot" aria-hidden />}
      {children}
    </span>
  );
}

const ALERT_ICON = { info: "info", warning: "alert-triangle", danger: "alert-circle" } as const;

export function Alert({
  tone = "info",
  title,
  onClose,
  children,
}: {
  tone?: "info" | "warning" | "danger";
  title?: ReactNode;
  onClose?: () => void;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className={cx("az-alert", `az-alert--${tone}`)} role={tone === "info" ? "status" : "alert"}>
      <Icon name={ALERT_ICON[tone]} size={18} className="az-alert__icon" />
      <div className="az-alert__content">
        {title && <p className="az-alert__title">{title}</p>}
        {children && <div className="az-alert__body">{children}</div>}
      </div>
      {onClose && <Button variant="ghost" size="sm" iconStart="x" aria-label="閉じる" className="az-alert__close" onClick={onClose} />}
    </div>
  );
}
