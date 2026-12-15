!macro customInstall
  ; Leave existing browsers alone and keep unattended updates non-interactive.
  ${If} ${isUpdated}
  ${OrIf} ${Silent}
    Goto orbilume_comet_done
  ${EndIf}
  IfFileExists "$PROGRAMFILES64\Perplexity\Comet\Application\comet.exe" orbilume_comet_done
  IfFileExists "$LOCALAPPDATA\Perplexity\Comet\Application\comet.exe" orbilume_comet_done
  IfFileExists "$LOCALAPPDATA\Programs\Comet\Application\comet.exe" orbilume_comet_done

  IfFileExists "$LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" 0 orbilume_comet_help
  MessageBox MB_YESNO|MB_ICONQUESTION "Orbilume utilise le navigateur Comet pour les sessions en ligne.$\r$\n$\r$\nInstaller Comet de Perplexity avec le Gestionnaire de paquets Windows ?" IDNO orbilume_comet_done
  DetailPrint "Installation de Comet via WinGet…"
  ClearErrors
  ExecWait '"$LOCALAPPDATA\Microsoft\WindowsApps\winget.exe" install --id Perplexity.Comet --exact --source winget --no-upgrade --accept-source-agreements' $0
  IfErrors orbilume_comet_help
  StrCmp $0 0 orbilume_comet_done
  DetailPrint "WinGet a quitté avec le code $0."

  orbilume_comet_help:
    MessageBox MB_YESNO|MB_ICONEXCLAMATION "Orbilume est installé. L’installation de Comet via WinGet n’a pas abouti ou WinGet est indisponible.$\r$\n$\r$\nOuvrir la page officielle de téléchargement de Comet ?" IDNO orbilume_comet_done
    ExecShell "open" "https://www.perplexity.ai/comet"
  orbilume_comet_done:
!macroend
