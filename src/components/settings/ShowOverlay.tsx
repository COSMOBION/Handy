import React from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "../ui/Dropdown";
import { SettingContainer } from "../ui/SettingContainer";
import { useSettings } from "../../hooks/useSettings";
import type { OverlayPosition, OverlayStyle } from "@/bindings";

interface ShowOverlayProps {
  descriptionMode?: "inline" | "tooltip";
  grouped?: boolean;
}

export const ShowOverlay: React.FC<ShowOverlayProps> = React.memo(
  ({ descriptionMode = "tooltip", grouped = false }) => {
    const { t } = useTranslation();
    const { getSetting, updateSetting, isUpdating } = useSettings();

    const styleOptions = [
      {
        value: "none",
        label: t("settings.advanced.overlay.style.options.none"),
      },
      {
        value: "minimal",
        label: t("settings.advanced.overlay.style.options.minimal"),
      },
      {
        value: "live",
        label: t("settings.advanced.overlay.style.options.live"),
      },
    ];

    const positionOptions = [
      {
        value: "bottom",
        label: t("settings.advanced.overlay.position.options.bottom"),
      },
      {
        value: "top",
        label: t("settings.advanced.overlay.position.options.top"),
      },
    ];

    const selectedStyle = (getSetting("overlay_style") ||
      "live") as OverlayStyle;
    // Only "top" and "bottom" are selectable; anything else (empty, or a legacy
    // "none" from before the position was retired) falls back to "bottom".
    const selectedPosition: OverlayPosition =
      getSetting("overlay_position") === "top" ? "top" : "bottom";

    const DEFAULT_CARD_COLOR = "#14161b";
    const DEFAULT_WAVE_COLOR = "#7dd3fc";
    const cardColor = getSetting("overlay_card_color") || DEFAULT_CARD_COLOR;
    const waveColor = getSetting("overlay_wave_color") || DEFAULT_WAVE_COLOR;

    return (
      <>
        <SettingContainer
          title={t("settings.advanced.overlay.style.title")}
          description={t("settings.advanced.overlay.style.description")}
          descriptionMode={descriptionMode}
          grouped={grouped}
        >
          <Dropdown
            options={styleOptions}
            selectedValue={selectedStyle}
            onSelect={(value) =>
              updateSetting("overlay_style", value as OverlayStyle)
            }
            disabled={isUpdating("overlay_style")}
          />
        </SettingContainer>

        {selectedStyle !== "none" && (
          <>
            <SettingContainer
              title={t("settings.advanced.overlay.position.title")}
              description={t("settings.advanced.overlay.position.description")}
              descriptionMode={descriptionMode}
              grouped={grouped}
            >
              <Dropdown
                options={positionOptions}
                selectedValue={selectedPosition}
                onSelect={(value) =>
                  updateSetting("overlay_position", value as OverlayPosition)
                }
                disabled={isUpdating("overlay_position")}
              />
            </SettingContainer>

            <SettingContainer
              title={t("settings.advanced.overlay.cardColor.title")}
              description={t("settings.advanced.overlay.cardColor.description")}
              descriptionMode={descriptionMode}
              grouped={grouped}
            >
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={cardColor}
                  onChange={(e) =>
                    updateSetting("overlay_card_color", e.target.value)
                  }
                  disabled={isUpdating("overlay_card_color")}
                  className="h-7 w-9 cursor-pointer rounded border border-mid-gray/30 bg-transparent p-0.5"
                />
                <span className="font-mono text-xs uppercase text-text/70">
                  {cardColor}
                </span>
                {cardColor.toLowerCase() !== DEFAULT_CARD_COLOR && (
                  <button
                    type="button"
                    onClick={() =>
                      updateSetting("overlay_card_color", DEFAULT_CARD_COLOR)
                    }
                    className="rounded px-2 py-1 text-xs text-text/60 transition-colors hover:bg-mid-gray/15 hover:text-text"
                  >
                    {t("settings.advanced.overlay.cardColor.reset")}
                  </button>
                )}
              </div>
            </SettingContainer>

            <SettingContainer
              title={t("settings.advanced.overlay.waveColor.title")}
              description={t("settings.advanced.overlay.waveColor.description")}
              descriptionMode={descriptionMode}
              grouped={grouped}
            >
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={waveColor}
                  onChange={(e) =>
                    updateSetting("overlay_wave_color", e.target.value)
                  }
                  disabled={isUpdating("overlay_wave_color")}
                  className="h-7 w-9 cursor-pointer rounded border border-mid-gray/30 bg-transparent p-0.5"
                />
                <span className="font-mono text-xs uppercase text-text/70">
                  {waveColor}
                </span>
                {waveColor.toLowerCase() !== DEFAULT_WAVE_COLOR && (
                  <button
                    type="button"
                    onClick={() =>
                      updateSetting("overlay_wave_color", DEFAULT_WAVE_COLOR)
                    }
                    className="rounded px-2 py-1 text-xs text-text/60 transition-colors hover:bg-mid-gray/15 hover:text-text"
                  >
                    {t("settings.advanced.overlay.waveColor.reset")}
                  </button>
                )}
              </div>
            </SettingContainer>
          </>
        )}
      </>
    );
  },
);
