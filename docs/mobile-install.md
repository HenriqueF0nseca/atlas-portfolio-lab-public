# Instalar o Atlas

Abre [o Atlas](https://atlas-portfolio-lab.onrender.com/portfolio) no navegador do telemóvel.

- No Android, abre o menu do Chrome e escolhe **Instalar app** ou **Adicionar ao ecrã principal**.
- No iPhone, abre o menu **Partilhar** do Safari, escolhe **Adicionar ao ecrã principal** e ativa **Abrir como aplicação web** quando a opção aparecer.

Ao escolher **Instalar app**, o Atlas abre numa janela própria. Alguns navegadores também permitem criar um atalho que abre no próprio navegador. As contas, as importações e os dados de mercado precisam de ligação à internet.

## Ficheiro APK para Android

O APK 1.2 abre o Atlas numa janela própria, a partir do ícone **Atlas**. Requer Android 8 ou posterior e uma ligação à internet. Podes instalar a atualização sobre a versão 1.1. A versão 1.2 usa o endereço indicado acima e pode pedir que voltes a entrar na tua conta.

Em Windows, com um JDK 17 e as ferramentas oficiais Android (plataforma 35 e Build Tools 35.0.0), executa o script abaixo a partir da raiz:

```powershell
pwsh -File scripts/hosting/build-atlas-android.ps1 -Jdk '<pasta do JDK>' -AndroidJar '<caminho para android.jar>' -BuildTools '<pasta dos Build Tools>'
```

O script valida a assinatura e escreve `Atlas.apk` em `.cache/atlas-android/build/`. Para atualizar instalações existentes, conserva o par de ficheiros de assinatura dessa pasta na conta Windows que o criou e incrementa `versionCode` no manifesto Android. A palavra-passe de assinatura está protegida pelo Windows e os ficheiros de assinatura ficam fora do Git.
