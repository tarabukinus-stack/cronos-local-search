using System.Windows;

namespace CronosLocalSearch;

public partial class MainWindow
{
    private void ShowSyntheticLinkedExample_Click(object sender, RoutedEventArgs e)
    {
        const string personId = "SYN-P-001";
        const string phoneLinkId = "SYN-PP-001";
        const string phoneId = "SYN-PH-001";
        const string addressId = "SYN-AD-001";
        const string passportId = "SYN-PT-001";
        const string questionnaireId = "SYN-AN-001";

        Results.Clear();
        Results.Add(new SearchResult
        {
            Title = "ТЕСТОВАЯ ЗАПИСЬ · Демонстрационный профиль",
            Source = "Синтетический пример",
            FieldCount = 6,
            FieldsText = string.Join(Environment.NewLine, new[]
            {
                "people [" + personId + "]",
                "Фамилия: Тестова",
                "Имя: Мария",
                "Отчество: Демонстрационная",
                "Дата рождения: 12.03.1990",
                "Связи:",
                "  people → people_phone [" + phoneLinkId + "] → phone [" + phoneId + "]",
                "  Телефон: +380 00 000 00 01",
                "  people → address [" + addressId + "]",
                "  Адрес: Тестовый город, Учебная улица, 1",
                "  people → passport [" + passportId + "]",
                "  ИНН: 0000000000",
                "  people → anketa [" + questionnaireId + "]",
                "  Анкета: тестовая запись; организация — Пример",
                "",
                "Все значения и идентификаторы вымышлены. Это встроенный пример интерфейса,",
                "он не читает и не изменяет подключённые папки."
            })
        });

        CountStatus.Text = "1 тестовая связка";
        FooterStatus.Text = "Показан встроенный пример связей. Подключённые базы не изменялись.";
        SearchProgressBar.Value = 100;
        ProgressPercent.Text = "100%";
        ProgressMessage.Text = "Пример связей показан";
        ProgressPanel.Visibility = Visibility.Visible;
        MarqueeProgress.Visibility = Visibility.Collapsed;
    }
}
