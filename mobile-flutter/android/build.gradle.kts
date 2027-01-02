allprojects {
    repositories {
        google()
        mavenCentral()
    }
}
val projectOutput = rootProject.layout.projectDirectory.dir("../build")
rootProject.layout.buildDirectory.set(projectOutput)
subprojects {
    layout.buildDirectory.set(projectOutput.dir(name))
}
subprojects { evaluationDependsOn(":app") }

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
