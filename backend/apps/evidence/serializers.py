from rest_framework import serializers

from apps.evidence.models import EvidenceImage


class EvidenceUploadSerializer(serializers.Serializer):
    image = serializers.FileField(allow_empty_file=True, max_length=None)


class EvidenceImageSerializer(serializers.ModelSerializer):
    purge_after = serializers.DateTimeField(allow_null=True, read_only=True)

    class Meta:
        model = EvidenceImage
        fields = ["id", "created_at", "purge_after"]


class EvidenceListSerializer(serializers.Serializer):
    results = EvidenceImageSerializer(many=True)
    can_edit = serializers.BooleanField()
    held = serializers.BooleanField()


class EvidenceErrorSerializer(serializers.Serializer):
    detail = serializers.CharField()
    code = serializers.CharField()
