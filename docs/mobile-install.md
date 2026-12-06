# Instalar o Atlas

Abre [o Atlas](https://atlaslab-b84n.onrender.com/portfolio) no navegador do telemóvel.

- No Android, abre o menu do Chrome e escolhe **Instalar app** ou **Adicionar ao ecrã principal**.
- No iPhone, abre o menu **Partilhar** do Safari, escolhe **Adicionar ao ecrã principal** e ativa **Abrir como aplicação web** quando a opção aparecer.

Esta instalação abre o Atlas numa janela própria. As contas, as importações e os dados de mercado continuam a precisar de ligação à internet.

## Ficheiro APK para Android

O lançador APK instala um ícone que abre o endereço do Atlas no navegador predefinido. Requer Android 8 ou posterior. Não pede permissões Android e não inclui credenciais ou dados da carteira.

Em Windows, com um JDK 17 e as ferramentas oficiais Android (plataforma 35 e Build Tools 35.0.0), executa o script abaixo a partir da raiz:

```powershell
pwsh -File scripts/hosting/build-atlas-android.ps1 -Jdk '<pasta do JDK>' -AndroidJar '<caminho para android.jar>' -BuildTools '<pasta dos Build Tools>'
```

O script valida a assinatura e escreve `Atlas.apk` em `.cache/atlas-android/build/`. Para atualizar instalações existentes, conserva o par de ficheiros de assinatura dessa pasta na conta Windows que o criou e incrementa `versionCode` no manifesto Android. A palavra-passe de assinatura está protegida pelo Windows e os ficheiros de assinatura ficam fora do Git.
