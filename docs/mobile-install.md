# Instalar o Atlas

Abre [o Atlas](https://atlaslab-b84n.onrender.com/portfolio) no navegador do telemóvel.

- No Android, abre o menu do Chrome e escolhe **Instalar app** ou **Adicionar ao ecrã principal**.
- No iPhone, abre o menu **Partilhar** do Safari, escolhe **Adicionar ao ecrã principal** e ativa **Abrir como aplicação web** quando a opção aparecer.

Ao escolher **Instalar app**, o Atlas abre numa janela própria. Alguns navegadores também permitem criar um atalho que abre no próprio navegador. As contas, as importações e os dados de mercado precisam de ligação à internet.

## Ficheiro APK para Android

O APK a partir da versão 1.1 abre o Atlas numa janela própria, a partir do ícone **Atlas**. Requer Android 8 ou posterior e uma ligação à internet. Na primeira abertura, entra com a tua conta Atlas. Podes instalar a atualização sobre a versão 1.0.

Em Windows, com um JDK 17 e as ferramentas oficiais Android (plataforma 35 e Build Tools 35.0.0), executa o script abaixo a partir da raiz:

```powershell
pwsh -File scripts/hosting/build-atlas-android.ps1 -Jdk '<pasta do JDK>' -AndroidJar '<caminho para android.jar>' -BuildTools '<pasta dos Build Tools>'
```

O script valida a assinatura e escreve `Atlas.apk` em `.cache/atlas-android/build/`. Para atualizar instalações existentes, conserva o par de ficheiros de assinatura dessa pasta na conta Windows que o criou e incrementa `versionCode` no manifesto Android. A palavra-passe de assinatura está protegida pelo Windows e os ficheiros de assinatura ficam fora do Git.
