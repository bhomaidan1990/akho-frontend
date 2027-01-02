import { createContext, useContext, useEffect, useState } from "react";

// Akho syntax colours from the Penpot Design Fixed primary #128663 family.
// Keyword and type use the primary, strings and titles keep warm accents so
// code stays scannable. Design review pending, see PR description.
const lightTheme: Record<string, string> = {
  ".hljs-comment": "#5f7161",
  ".hljs-doctag": "#0b6e4f",
  ".hljs-keyword": "#0b6e4f",
  ".hljs-meta .hljs-keyword": "#0b6e4f",
  ".hljs-template-tag": "#0b6e4f",
  ".hljs-template-variable": "#0b6e4f",
  ".hljs-type": "#0b6e4f",
  ".hljs-variable.language_": "#0b6e4f",
  ".hljs-title": "#7a4a12",
  ".hljs-title.class_": "#14532d",
  ".hljs-title.class_.inherited__": "#14532d",
  ".hljs-title.function_": "#7a4a12",
  ".hljs-built_in": "#7a4a12",
  ".hljs-name": "#0b6e4f",
  ".hljs-tag": "#0b6e4f",
  ".hljs-attr": "#14532d",
  ".hljs-attribute": "#14532d",
  ".hljs-literal": "#14532d",
  ".hljs-meta": "#14532d",
  ".hljs-number": "#0e7490",
  ".hljs-operator": "#14532d",
  ".hljs-variable": "#14532d",
  ".hljs-selector-attr": "#14532d",
  ".hljs-selector-class": "#14532d",
  ".hljs-selector-id": "#14532d",
  ".hljs-regexp": "#9a3412",
  ".hljs-string": "#9a3412",
  ".hljs-meta .hljs-string": "#9a3412",
  ".hljs-params": "#14532d",
};

const darkTheme: Record<string, string> = {
  ".hljs-comment": "#8fae94",
  ".hljs-doctag": "#3ecf9a",
  ".hljs-keyword": "#3ecf9a",
  ".hljs-meta .hljs-keyword": "#3ecf9a",
  ".hljs-template-tag": "#3ecf9a",
  ".hljs-template-variable": "#3ecf9a",
  ".hljs-type": "#3ecf9a",
  ".hljs-variable.language_": "#3ecf9a",
  ".hljs-title": "#e3c07f",
  ".hljs-title.class_": "#a7e8c5",
  ".hljs-title.class_.inherited__": "#a7e8c5",
  ".hljs-title.function_": "#e3c07f",
  ".hljs-built_in": "#e3c07f",
  ".hljs-name": "#3ecf9a",
  ".hljs-tag": "#3ecf9a",
  ".hljs-attr": "#a7e8c5",
  ".hljs-attribute": "#a7e8c5",
  ".hljs-literal": "#a7e8c5",
  ".hljs-meta": "#a7e8c5",
  ".hljs-number": "#7dd3e8",
  ".hljs-operator": "#a7e8c5",
  ".hljs-variable": "#a7e8c5",
  ".hljs-selector-attr": "#a7e8c5",
  ".hljs-selector-class": "#a7e8c5",
  ".hljs-selector-id": "#a7e8c5",
  ".hljs-regexp": "#f0a868",
  ".hljs-string": "#f0a868",
  ".hljs-meta .hljs-string": "#f0a868",
  ".hljs-params": "#a7e8c5",
};

function currentTheme(): Record<string, string> {
  // The app background is dark by default and a host may override it through
  // the editor background variable, so palette follows the actual surface,
  // not the system scheme. Light palette on the dark app fails contrast.
  const background = getComputedStyle(document.body)
    .getPropertyValue("--vscode-editor-background")
    .trim();
  const match = background.match(/^#([0-9a-f]{6})$/i);
  if (!match) {
    return darkTheme;
  }
  const value = parseInt(match[1], 16);
  const luminance =
    ((value >> 16) & 0xff) + ((value >> 8) & 0xff) + (value & 0xff);
  return luminance / 3 >= 128 ? lightTheme : darkTheme;
}

interface SyntaxThemeContextType {
  theme: Record<string, string>;
}

export const SyntaxThemeContext = createContext<SyntaxThemeContextType>({
  theme: currentTheme(),
});

export const SyntaxThemeProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const [theme, setTheme] = useState<Record<string, string>>(currentTheme);

  useEffect(() => {
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const update = () => setTheme(currentTheme());
    scheme.addEventListener("change", update);
    return () => scheme.removeEventListener("change", update);
  }, []);

  return (
    <SyntaxThemeContext.Provider value={{ theme }}>
      {children}
    </SyntaxThemeContext.Provider>
  );
};

export const useSyntaxTheme = () => useContext(SyntaxThemeContext);
