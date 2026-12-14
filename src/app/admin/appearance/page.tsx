import type { Metadata } from "next";
import { CORNER_LABELS, CORNER_STYLES, LAYOUTS, LAYOUT_LABELS, REQUEST_STYLES, REQUEST_STYLE_LABELS, THEMES, THEME_KEYS, readAppearance } from "@/modules/organisation/domain";
import { appLogoRef, readStoredLogo } from "@/modules/organisation/domain";
import { getCompanySettings } from "@/modules/organisation";
import { AdminShell } from "@/app/admin/admin-shell";
import { requireAdminPage } from "@/app/_lib/page-context";
import { ActionForm } from "@/components/forms/action-form";
import { CheckboxField, SelectField } from "@/components/ui/fields";
import { card, choiceCard, cx, focusRing } from "@/components/ui/styles";
import { updateAppearanceAction } from "@/app/admin/appearance/actions";
import { ThemePreview } from "./theme-preview";
import { LogoCard } from "./logo-card";

export const metadata: Metadata = { title: "Appearance · Admin · OOOhm" };

export default async function AppearancePage() {
  const { actor, ctx, nav } = await requireAdminPage();
  const { company } = await getCompanySettings(ctx, actor);
  const current = readAppearance(company);
  const stored = readStoredLogo(company);
  const logo = stored ? appLogoRef(stored, company.name) : null;

  return (
    <AdminShell
      nav={nav}
      section="appearance"
      title="Appearance"
      description="Choose how OOOhm looks for everyone in your company. People can’t change it for themselves, so pick what fits your team."
    >
      <LogoCard logo={logo} />

      <section aria-label="Appearance settings" className={card}>
        <ActionForm action={updateAppearanceAction} submitLabel="Save appearance" pendingLabel="Saving…" className="space-y-6">
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Theme</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {THEME_KEYS.map((key) => (
                <label
                  key={key}
                  className="cursor-pointer space-y-2 rounded-2xl border border-border p-2 has-[:checked]:border-accent has-[:checked]:ring-2 has-[:checked]:ring-accent/30 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent/40"
                >
                  <ThemePreview theme={key} />
                  <span className="flex items-start gap-2 px-1 pb-1">
                    <input
                      type="radio"
                      name="theme"
                      value={key}
                      defaultChecked={current.theme === key}
                      className="mt-1 accent-[var(--accent)]"
                    />
                    <span>
                      <span className="block text-sm font-medium">{THEMES[key].label}</span>
                      <span className="block text-xs text-muted">{THEMES[key].description}</span>
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted">
              Only Classic, with its own accent, has a dark version: there each person’s choice of light, dark or automatic (on their
              account page) applies. The other themes are light only.
            </p>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Accent color</legend>
            <CheckboxField
              label="Use our own accent color instead of the theme’s"
              name="customAccent"
              defaultChecked={current.accentColor !== null}
              hint="It colors the main button, today’s date and selected items. Pale colors keep their fill and get a darker shade for text, so everything stays readable. The color below applies only while this is ticked."
            />
            <div className="flex items-center gap-3">
              <label htmlFor="accent-color" className="text-sm">
                Color
              </label>
              <input
                id="accent-color"
                type="color"
                name="accentColor"
                defaultValue={current.accentColor ?? THEMES[current.theme].accent}
                className={cx("h-9 w-14 cursor-pointer rounded-md border border-field bg-surface p-1", focusRing)}
              />
            </div>
          </fieldset>

          <SelectField
            label="Corners"
            name="corners"
            defaultValue={current.corners}
            options={CORNER_STYLES.map((c) => ({ value: c, label: CORNER_LABELS[c] }))}
            hint="Overrides how rounded cards, fields and buttons are in every theme."
          />

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">How people ask for time off</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {REQUEST_STYLES.map((style) => (
                <label
                  key={style}
                  className={choiceCard}
                >
                  <input
                    type="radio"
                    name="requestStyle"
                    value={style}
                    defaultChecked={current.requestStyle === style}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span>
                    <span className="block text-sm font-medium">{REQUEST_STYLE_LABELS[style].label}</span>
                    <span className="block text-xs text-muted">{REQUEST_STYLE_LABELS[style].description}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted">Both send the same request and show the same day count. Only the layout on Home changes.</p>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Layout (trial)</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {LAYOUTS.map((layout) => (
                <label
                  key={layout}
                  className={choiceCard}
                >
                  <input type="radio" name="layout" value={layout} defaultChecked={current.layout === layout} className="mt-1 accent-[var(--accent)]" />
                  <span>
                    <span className="block text-sm font-medium">{LAYOUT_LABELS[layout].label}</span>
                    <span className="block text-xs text-muted">{LAYOUT_LABELS[layout].description}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted">Try one for a while, then switch back. Every screen keeps the same actions; only spacing, shape and navigation change.</p>
          </fieldset>
        </ActionForm>
      </section>
    </AdminShell>
  );
}
